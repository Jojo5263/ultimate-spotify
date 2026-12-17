import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AiGenerateResult, AiLyricsResult, LyricLine, LyricsQuery } from '../shared/types'

/**
 * Gemini-KI für Songtexte ohne (synchronisierten) Text.
 *
 * Drei sparsame Modi, je ein Call pro Schritt, alles gecacht:
 *  1. generateLyrics – Text aus Modellwissen erzeugen (mit found-Flag:
 *     unbekannte Songs werden ehrlich als nicht gefunden gemeldet).
 *  2. transcribeChunk (ohne plainLines) – Audio-Ausschnitt transkribieren.
 *  3. transcribeChunk (mit plainLines) – echte Zeilen auf Audio-Ausschnitt timen.
 *
 * Quoten-Schutz: Mindestabstand zwischen Calls, persistentes Tageslimit,
 * ein Retry nach 429 nur bei der Generierung, sonst stiller Fallback.
 * Der Key liegt in einer 0600-Datei im userData-Ordner (nie im Repo).
 */

const MODEL = 'gemini-flash-lite-latest'
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`
const MIN_CALL_INTERVAL_MS = 3000
const MAX_CALLS_PER_DAY = 120

let userDataDir = ''
let lastCallAt = 0
const inflight = new Map<string, Promise<AiGenerateResult>>()

type AiCache = {
  calls: { date: string; count: number }
  tracks: Record<string, AiLyricsResult | null>
}

let cache: AiCache | null = null

export class GeminiError extends Error {
  readonly kind: 'rate-limit' | 'auth' | 'network' | 'bad-response'
  constructor(kind: GeminiError['kind'], message: string) {
    super(message)
    this.kind = kind
  }
}

export function configureGemini(dir: string): void {
  userDataDir = dir
  cache = null
}

function keyFilePath(): string {
  return join(userDataDir, 'gemini_api_key')
}

function cacheFilePath(): string {
  return join(userDataDir, 'ai-cache.json')
}

function resolveApiKey(): string | null {
  const fromEnv = process.env['GEMINI_API_KEY']?.trim()
  if (fromEnv) return fromEnv
  if (!userDataDir) return null
  try {
    const path = keyFilePath()
    if (!existsSync(path)) return null
    return readFileSync(path, 'utf8').trim() || null
  } catch {
    return null
  }
}

export function hasGeminiKey(): boolean {
  return resolveApiKey() !== null
}

export function setGeminiKey(key: string): boolean {
  const trimmed = key.trim()
  if (!trimmed || !userDataDir) return hasGeminiKey()
  const path = keyFilePath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, trimmed + '\n', { mode: 0o600 })
  return true
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10)
}

async function loadCache(): Promise<AiCache> {
  if (cache) return cache
  cache = { calls: { date: todayKey(), count: 0 }, tracks: {} }
  if (!userDataDir) return cache
  try {
    const path = cacheFilePath()
    if (existsSync(path)) {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<AiCache>
      if (parsed && typeof parsed === 'object') {
        cache = {
          calls:
            parsed.calls && parsed.calls.date === todayKey()
              ? { date: todayKey(), count: parsed.calls.count ?? 0 }
              : { date: todayKey(), count: 0 },
          tracks: parsed.tracks && typeof parsed.tracks === 'object' ? parsed.tracks : {}
        }
      }
    }
  } catch {
    cache = { calls: { date: todayKey(), count: 0 }, tracks: {} }
  }
  return cache
}

function saveCache(): void {
  if (!userDataDir || !cache) return
  try {
    mkdirSync(userDataDir, { recursive: true })
    writeFileSync(cacheFilePath(), JSON.stringify(cache, null, 2), 'utf8')
  } catch {
    // nicht kritisch
  }
}

export function aiCacheKey(query: LyricsQuery): string {
  if (query.uri) return query.uri
  const artists = query.artists.map((a) => a.toLowerCase().trim()).join('|')
  const dur = query.durationMs ? Math.round(query.durationMs / 1000) : 0
  return `${query.trackName.toLowerCase().trim()}::${artists}::${dur}`
}

export function setCachedAiResult(key: string, result: AiLyricsResult | null): void {
  void loadCache().then((store) => {
    store.tracks[key] = result
    saveCache()
  })
}

async function waitForSlot(store: AiCache): Promise<void> {
  if (store.calls.date !== todayKey()) {
    store.calls = { date: todayKey(), count: 0 }
  }
  if (store.calls.count >= MAX_CALLS_PER_DAY) {
    throw new GeminiError('rate-limit', 'Daily Gemini call budget reached')
  }
  const wait = Math.max(0, MIN_CALL_INTERVAL_MS - (Date.now() - lastCallAt))
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  lastCallAt = Date.now()
  store.calls.count += 1
  saveCache()
}

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }

async function callGemini(parts: GeminiPart[], schema: Record<string, unknown>): Promise<unknown> {
  const apiKey = resolveApiKey()
  if (!apiKey) throw new GeminiError('auth', 'No Gemini API key configured')
  const store = await loadCache()
  await waitForSlot(store)

  const body = {
    contents: [{ parts }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: schema
    }
  }

  let response: Response
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000)
    })
  } catch (err) {
    throw new GeminiError('network', err instanceof Error ? err.message : 'Network error')
  }

  if (response.status === 429) throw new GeminiError('rate-limit', 'Gemini rate limit (429)')
  if (response.status === 401 || response.status === 403) {
    throw new GeminiError('auth', `Gemini auth failed (${response.status})`)
  }
  if (!response.ok) throw new GeminiError('network', `Gemini HTTP ${response.status}`)

  const json = (await response.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[]
  }
  const text = (json.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part.text ?? '')
    .join('')
  if (!text) throw new GeminiError('bad-response', 'Empty Gemini response')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new GeminiError('bad-response', 'Gemini response is not valid JSON')
  }
}

/* ------------------------------------------------------------------ */
/* Reine Validierung (testbar)                                        */
/* ------------------------------------------------------------------ */

type RawTimedLine = { t?: unknown; text?: unknown }

function normalizeLineText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Validiert/rehabilitiert rohe {t (Sekunden), text}-Zeilen: sortieren,
 * in [0, duration] klemmen, streng monoton machen, Dubletten entfernen.
 */
export function validateTimedLines(
  raw: unknown,
  durationMs: number
): Array<{ startSec: number; text: string }> {
  if (!Array.isArray(raw)) return []
  const out: Array<{ startSec: number; text: string }> = []
  const items: Array<{ startSec: number; text: string }> = []
  for (const entry of raw as RawTimedLine[]) {
    const t = typeof entry?.t === 'number' && Number.isFinite(entry.t) ? entry.t : null
    const text = typeof entry?.text === 'string' ? normalizeLineText(entry.text) : ''
    if (t === null || !text) continue
    let startSec = Math.max(0, t)
    if (durationMs > 0) startSec = Math.min(startSec, durationMs / 1000)
    items.push({ startSec, text })
  }
  items.sort((a, b) => a.startSec - b.startSec)
  for (const item of items) {
    const prev = out[out.length - 1]
    if (prev && item.startSec <= prev.startSec) continue
    if (prev && item.text === prev.text && item.startSec - prev.startSec < 1.5) continue
    out.push(item)
  }
  return out
}

function toLyricLines(validated: Array<{ startSec: number; text: string }>): LyricLine[] {
  return validated.map((line) => ({ timeMs: Math.round(line.startSec * 1000), text: line.text }))
}

/**
 * Mischt neue Chunk-Zeilen in den akkumulierten Stand (Überlappungs-Dedupe
 * über normalisierten Text + Zeitnähe). Pure Funktion (testbar).
 */
export function mergeChunkLines(
  existing: LyricLine[],
  incoming: Array<{ startSec: number; text: string }>
): LyricLine[] {
  const merged = [...existing]
  const seen = new Set(
    merged.map((line) => `${Math.round((line.timeMs ?? 0) / 1000)}|${normalizeLineText(line.text).toLowerCase()}`)
  )
  for (const line of incoming) {
    const timeMs = Math.round(line.startSec * 1000)
    const key = `${Math.round(line.startSec)}|${normalizeLineText(line.text).toLowerCase()}`
    if (seen.has(key)) continue
    const prev = merged[merged.length - 1]
    if (prev && normalizeLineText(prev.text).toLowerCase() === normalizeLineText(line.text).toLowerCase()) {
      continue
    }
    seen.add(key)
    merged.push({ timeMs, text: line.text })
  }
  merged.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
  return merged
}

/* ------------------------------------------------------------------ */
/* Modus 1: Songtext aus Modellwissen generieren (mit found-Flag)     */
/* ------------------------------------------------------------------ */

const GENERATE_SCHEMA = {
  type: 'object',
  properties: {
    found: { type: 'boolean' },
    language: { type: 'string' },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { t: { type: 'number' }, text: { type: 'string' } },
        required: ['t', 'text']
      }
    }
  },
  required: ['found', 'lines']
}

async function generateLyricsUncached(query: LyricsQuery): Promise<AiGenerateResult> {
  const durationSec = query.durationMs ? Math.round(query.durationMs / 1000) : 0
  const prompt = [
    `You are given a song: "${query.trackName}" by ${query.artists.join(', ') || 'unknown artist'}` +
      (durationSec > 0 ? `, duration ${durationSec} seconds.` : '.'),
    'If you confidently know the exact lyrics of THIS song, return them with',
    'found=true, the language code of the original lyrics (e.g. "de"), and for',
    'every sung line its start time `t` in seconds from the beginning of the track',
    '(first line usually starts after a short intro). Include repeated choruses',
    'repeatedly with their own timestamps. Do NOT invent lyrics for a song you',
    'do not reliably know: return found=false with empty lines instead.'
  ].join(' ')

  const run = async (): Promise<AiGenerateResult> => {
    const parsed = (await callGemini([{ text: prompt }], GENERATE_SCHEMA)) as {
      found?: boolean
      language?: string
      lines?: unknown
    }
    const store = await loadCache()
    const key = aiCacheKey(query)
    if (!parsed.found) {
      store.tracks[key] = null
      saveCache()
      return { state: 'not-found' }
    }
    const validated = validateTimedLines(parsed.lines, query.durationMs ?? 0)
    if (validated.length < 4) {
      store.tracks[key] = null
      saveCache()
      return { state: 'not-found' }
    }
    const result: AiLyricsResult = {
      source: 'gemini-generated',
      lines: toLyricLines(validated),
      language: typeof parsed.language === 'string' && parsed.language ? parsed.language : undefined
    }
    store.tracks[key] = result
    saveCache()
    return { state: 'found', lyrics: result }
  }

  try {
    return await run()
  } catch (err) {
    if (err instanceof GeminiError && err.kind === 'rate-limit') {
      // Ein Retry nach Pause – danach ehrlich aufgeben (kein Cache-Eintrag).
      await new Promise((resolve) => setTimeout(resolve, 15000))
      try {
        return await run()
      } catch {
        return { state: 'error' }
      }
    }
    return { state: 'error' }
  }
}

export async function generateLyrics(query: LyricsQuery): Promise<AiGenerateResult> {
  const store = await loadCache()
  const key = aiCacheKey(query)
  if (key in store.tracks) {
    const cached = store.tracks[key]
    return cached ? { state: 'found', lyrics: cached } : { state: 'not-found' }
  }
  if (!resolveApiKey()) return { state: 'error' }

  const pending = inflight.get(key)
  if (pending) return pending
  const job = generateLyricsUncached(query).finally(() => inflight.delete(key))
  inflight.set(key, job)
  return job
}

/* ------------------------------------------------------------------ */
/* Modi 2+3: Audio-Ausschnitt transkribieren / Plain-Zeilen timen     */
/* ------------------------------------------------------------------ */

const TRANSCRIBE_SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { t: { type: 'number' }, text: { type: 'string' } },
        required: ['t', 'text']
      }
    }
  },
  required: ['lines']
}

const ALIGN_SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { i: { type: 'integer' }, t: { type: 'number' } },
        required: ['i', 't']
      }
    }
  },
  required: ['lines']
}

export type TranscribeChunkResult = Array<{ startSec: number; text: string }>

/**
 * Transkribiert einen Audio-Ausschnitt. Mit plainLines: liefert nur
 * Zeitstempel pro Zeilenindex (Text bleibt unverändert).
 * `chunkStartSec` wird auf die absoluten Startzeiten addiert.
 */
export async function transcribeChunk(args: {
  audioBase64: string
  mimeType: string
  chunkStartSec: number
  plainLines?: string[]
}): Promise<TranscribeChunkResult> {
  const audioPart: GeminiPart = {
    inlineData: { mimeType: args.mimeType, data: args.audioBase64 }
  }

  if (args.plainLines && args.plainLines.length > 0) {
    const numbered = args.plainLines.map((line, i) => `${i}: ${line}`).join('\n')
    const prompt = [
      'This audio clip is part of a song. Below are its lyrics WITHOUT timings, numbered from 0.',
      'For each line that is actually sung in this clip, return its zero-based index `i` and the',
      'start time `t` in seconds RELATIVE to the beginning of this clip.',
      'Only include lines sung in this clip. Lines:\n',
      numbered
    ].join('\n')
    const parsed = (await callGemini([audioPart, { text: prompt }], ALIGN_SCHEMA)) as {
      lines?: Array<{ i?: number; t?: number }>
    }
    const out: TranscribeChunkResult = []
    for (const entry of parsed.lines ?? []) {
      const idx = typeof entry?.i === 'number' ? entry.i : null
      const t = typeof entry?.t === 'number' && Number.isFinite(entry.t) ? entry.t : null
      if (idx === null || t === null) continue
      const text = args.plainLines[idx]
      if (!text) continue
      out.push({ startSec: args.chunkStartSec + Math.max(0, t), text })
    }
    out.sort((a, b) => a.startSec - b.startSec)
    return out
  }

  const prompt = [
    'Transcribe the sung lyrics in this audio clip.',
    'Return every sung line with its start time `t` in seconds RELATIVE to the beginning of this clip.',
    'Keep the original language of the lyrics. Do not add commentary or timestamps you are unsure about;',
    'only include lines you can clearly hear.'
  ].join(' ')
  const parsed = (await callGemini([audioPart, { text: prompt }], TRANSCRIBE_SCHEMA)) as {
    lines?: unknown
  }
  const validated = validateTimedLines(parsed.lines, 0)
  return validated.map((line) => ({
    startSec: args.chunkStartSec + line.startSec,
    text: line.text
  }))
}
