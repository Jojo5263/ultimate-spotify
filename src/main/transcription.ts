import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { GeminiError, aiCacheKey, mergeChunkLines, setCachedAiResult, transcribeChunk } from './gemini.ts'
import type { AiLyricsSource, LyricLine, LyricsQuery } from '../shared/types'

/**
 * Live-Audio-Transkription über den PipeWire-Monitor der Standard-Senke.
 *
 * ffmpeg nimmt den Monitor als rohes PCM (Mono, 16 kHz) auf; alle 45 s wird
 * ein Häppchen als WAV an Gemini geschickt. Die Zeilen werden kumulativ
 * aufgebaut und per Callback an den Renderer gestreamt.
 */

const execFileAsync = promisify(execFile)

const SAMPLE_RATE = 16000
const BYTES_PER_SEC = SAMPLE_RATE * 2 // 16-bit mono
const CHUNK_SEC = 45
const FIRST_CHUNK_SEC = 20
const CHUNK_BYTES = CHUNK_SEC * BYTES_PER_SEC
const FIRST_CHUNK_BYTES = FIRST_CHUNK_SEC * BYTES_PER_SEC
const MIN_PARTIAL_SEC = 5

export type AiLinesPush = {
  uri: string
  source: AiLyricsSource
  lines: LyricLine[]
  complete: boolean
}

function makeWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

type Session = { stop: () => Promise<void> }
let active: Session | null = null

export async function stopTranscription(): Promise<void> {
  if (!active) return
  const session = active
  active = null
  await session.stop()
}

export async function startTranscription(opts: {
  query: LyricsQuery
  mode: 'transcribe' | 'align'
  plainLines?: string[]
  onLines: (push: AiLinesPush) => void
}): Promise<void> {
  await stopTranscription()

  const sink = (await execFileAsync('pactl', ['get-default-sink'])).stdout.trim()
  const monitor = `${sink}.monitor`
  const source: AiLyricsSource = opts.mode === 'align' ? 'gemini-timestamped' : 'gemini-transcribed'
  const uri = opts.query.uri ?? ''

  const ffmpeg: ChildProcess = spawn(
    'ffmpeg',
    ['-f', 'pulse', '-i', monitor, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  )

  let stopped = false
  let lines: LyricLine[] = []
  let buffer: Buffer = Buffer.alloc(0)
  let chunkStartSec = 0
  let chain: Promise<void> = Promise.resolve()

  const sendChunk = async (pcm: Buffer, startSec: number): Promise<void> => {
    if (stopped) return
    try {
      const result = await transcribeChunk({
        audioBase64: makeWav(pcm).toString('base64'),
        mimeType: 'audio/wav',
        chunkStartSec: startSec,
        plainLines: opts.mode === 'align' ? opts.plainLines : undefined
      })
      if (stopped) return
      if (result.length > 0) {
        lines = mergeChunkLines(lines, result)
        opts.onLines({ uri, source, lines: [...lines], complete: false })
      }
    } catch (err) {
      if (err instanceof GeminiError && (err.kind === 'rate-limit' || err.kind === 'auth')) {
        // Session ehrlich beenden und Teilergebnis sichern.
        void session.stop()
      }
      // Netzwerkfehler: Häppchen auslassen und weiterlaufen.
    }
  }

  const drain = async (): Promise<void> => {
    // Erster Chunk kürzer (20 s), damit erste Zeilen schneller erscheinen.
    while (!stopped) {
      const limit = chunkStartSec === 0 ? FIRST_CHUNK_BYTES : CHUNK_BYTES
      if (buffer.length < limit) break
      const pcm = buffer.subarray(0, limit)
      buffer = buffer.subarray(limit)
      const startSec = chunkStartSec
      chunkStartSec += limit / BYTES_PER_SEC
      await sendChunk(Buffer.from(pcm), startSec)
    }
  }

  ffmpeg.stdout?.on('data', (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk])
    chain = chain.then(drain).catch(() => undefined)
  })

  // ffmpeg stirbt unerwartet (z. B. Quelle weg): Ergebnis als fertig melden,
  // damit die UI nicht ewig im Ladezustand hängt.
  const onUnexpectedEnd = (): void => {
    if (stopped) return
    stopped = true
    if (lines.length >= 4) {
      setCachedAiResult(aiCacheKey(opts.query), { source, lines: [...lines] })
    }
    opts.onLines({ uri, source, lines: [...lines], complete: true })
  }
  ffmpeg.on('error', onUnexpectedEnd)
  ffmpeg.on('exit', onUnexpectedEnd)

  const session: Session = {
    stop: async () => {
      if (stopped) return
      stopped = true
      try {
        ffmpeg.kill('SIGTERM')
      } catch {
        // bereits beendet
      }
      await chain.catch(() => undefined)
      // Reststück noch verarbeiten, wenn es lang genug ist.
      if (buffer.length >= MIN_PARTIAL_SEC * BYTES_PER_SEC) {
        const pcm = Buffer.from(buffer)
        buffer = Buffer.alloc(0)
        try {
          const result = await transcribeChunk({
            audioBase64: makeWav(pcm).toString('base64'),
            mimeType: 'audio/wav',
            chunkStartSec,
            plainLines: opts.mode === 'align' ? opts.plainLines : undefined
          })
          if (result.length > 0) lines = mergeChunkLines(lines, result)
        } catch {
          // Teilergebnis zählt trotzdem.
        }
      }
      if (lines.length >= 4) {
        setCachedAiResult(aiCacheKey(opts.query), { source, lines: [...lines] })
      }
      if (lines.length > 0) {
        opts.onLines({ uri, source, lines: [...lines], complete: true })
      }
      if (active === session) active = null
    }
  }

  active = session
}
