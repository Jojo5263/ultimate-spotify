/**
 * Ultimate Spotify — live HTTP stream of the hub master sink for
 * Sonos speakers.
 *
 * One ffmpeg process captures the PipeWire monitor source
 * (`<masterSink>.monitor`, Pulse input — same source the visualizer
 * uses) and encodes MP3 to stdout; a tiny node:http server fans the
 * chunks out to every connected speaker at `/stream/<token>.mp3`.
 * Sonos cannot receive raw PCM from PipeWire, so this stream is the
 * bridge: the group coordinator pulls it, followers play along
 * (Sonos keeps the group in sync internally).
 *
 * Transport/encoder are injectable (`spawnFn`) for tests.
 */

import { spawn as defaultSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

export class SonosStreamService {
  constructor({
    masterSink = 'UltimateMaster',
    host = '0.0.0.0',
    port = 0,
    ffmpegPath = 'ffmpeg',
    bitrate = '192k',
    token = randomUUID(),
    spawnFn = defaultSpawn
  } = {}) {
    this.masterSink = masterSink
    this.host = host
    this.requestedPort = port
    this.ffmpegPath = ffmpegPath
    this.bitrate = bitrate
    this.token = token
    this.spawnFn = spawnFn
    this.server = null
    this.child = null
    this.clients = new Set()
    this.hostIp = null
    this.lastError = null
    this.stopping = false
  }

  get running() {
    return Boolean(this.server && this.child)
  }

  get port() {
    const addr = this.server?.address()
    return addr && typeof addr === 'object' ? addr.port : this.requestedPort
  }

  get path() {
    return `/stream/${this.token}.mp3`
  }

  urlFor(hostIp) {
    this.hostIp = hostIp
    return `http://${hostIp}:${this.port}${this.path}`
  }

  broadcast(chunk) {
    for (const res of this.clients) {
      try {
        res.write(chunk)
      } catch {
        this.clients.delete(res)
      }
    }
  }

  endClients() {
    for (const res of this.clients) {
      try {
        res.end()
      } catch {
        /* already gone */
      }
    }
    this.clients.clear()
  }

  async start() {
    if (this.running) return this.port
    this.stopping = false
    this.lastError = null
    const server = createServer((req, res) => {
      const pathname = (req.url || '').split('?')[0]
      if (pathname !== this.path) {
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('not found')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive'
      })
      // Headers sofort senden – sonst wartet der Player auf den
      // ersten Audio-Chunk, bevor er die Antwort überhaupt annimmt.
      res.flushHeaders()
      this.clients.add(res)
      const cleanup = () => this.clients.delete(res)
      res.on('close', cleanup)
      req.on('close', cleanup)
    })
    this.server = server
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.requestedPort, this.host, resolve)
    })

    let stderrTail = ''
    const child = this.spawnFn(this.ffmpegPath, [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'pulse',
      '-i', `${this.masterSink}.monitor`,
      '-vn',
      '-c:a', 'libmp3lame',
      '-b:a', this.bitrate,
      '-f', 'mp3',
      'pipe:1'
    ])
    this.child = child
    child.stdout?.on('data', (chunk) => this.broadcast(chunk))
    child.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-2000)
    })
    child.on('error', (err) => {
      this.lastError = `ffmpeg-Start fehlgeschlagen: ${err instanceof Error ? err.message : err}`
      this.endClients()
      this.child = null
    })
    child.on('exit', (code) => {
      const wasRunning = this.child === child
      if (wasRunning) this.child = null
      if (!this.stopping && wasRunning) {
        this.lastError =
          `ffmpeg beendet (Code ${code})${stderrTail ? `: ${stderrTail.trim().split('\n').pop()}` : ''}`
        this.endClients()
        const srv = this.server
        this.server = null
        srv?.close(() => {})
      }
    })
    return this.port
  }

  async stop() {
    this.stopping = true
    const child = this.child
    this.child = null
    try {
      child?.kill('SIGTERM')
    } catch {
      /* already gone */
    }
    this.endClients()
    const server = this.server
    this.server = null
    if (server) {
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}
