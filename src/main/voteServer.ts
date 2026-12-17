import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import type { BridgeState } from '../shared/types'

/**
 * Vote-Skip für Gäste per Handy: Der Jam-QR-Code führt auf diese lokale
 * Webseite (LAN). Gäste stimmen mit einem Klick fürs Überspringen ab;
 * ab der eingestellten Stimmenzahl wird der Song über Soloist gewechselt.
 * Identität = Token im localStorage des Handys (kein Login). Stimmen
 * werden pro Track zurückgesetzt.
 */

export function pickLanAddress(
  interfaces: ReturnType<typeof networkInterfaces>
): string | null {
  const candidates: string[] = []
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) candidates.push(entry.address)
    }
  }
  if (candidates.length === 0) return null
  // Bevorzuge typische Heimnetz-Bereiche.
  const preferred = candidates.find((ip) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip))
  return preferred ?? candidates[0]
}

/** Reine Vote-Logik (testbar). */
export class VoteTracker {
  private trackUri = ''
  private voters = new Set<string>()
  private needed: number

  constructor(needed: number) {
    this.needed = needed
  }

  setNeeded(needed: number): void {
    this.needed = Math.max(1, Math.round(needed))
  }

  get neededCount(): number {
    return this.needed
  }

  get count(): number {
    return this.voters.size
  }

  onTrackChange(uri: string): void {
    if (uri !== this.trackUri) {
      this.trackUri = uri
      this.voters.clear()
    }
  }

  /** Stimmt ein Token ab. Liefert Gesamtzahl + ob geskippt werden soll. */
  vote(token: string): { votes: number; needed: number; shouldSkip: boolean } {
    const clean = token.trim()
    if (clean) this.voters.add(clean)
    const shouldSkip = this.voters.size >= this.needed
    return { votes: this.voters.size, needed: this.needed, shouldSkip }
  }

  hasVoted(token: string): boolean {
    return this.voters.has(token.trim())
  }
}

export type VoteServerInfo = {
  running: boolean
  url: string | null
  votes: number
  needed: number
}

type Deps = {
  getState: () => BridgeState | null
  getJamUrl: () => string
  onSkip: () => void
  onChanged: () => void
}

const VOTE_PAGE = (jamUrl: string) => `<!doctype html>
<html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Ultimate Spotify — Vote Skip</title>
<style>
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; background:#0b0b0b; color:#fff; min-height:100dvh; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:24px; text-align:center; }
  .card { width:100%; max-width:420px; }
  .kicker { color:#1ed760; font-size:13px; font-weight:800; letter-spacing:.14em; text-transform:uppercase; margin-bottom:10px; }
  h1 { font-size:28px; margin:0 0 6px; line-height:1.15; }
  .artist { color:#b3b3b3; font-size:17px; margin-bottom:26px; }
  .bigbtn { display:block; width:100%; padding:18px 20px; border:0; border-radius:999px; background:#1ed760; color:#000; font-size:19px; font-weight:800; cursor:pointer; }
  .bigbtn:disabled { background:#2a2a2a; color:#8a8a8a; cursor:default; }
  .progress { height:8px; border-radius:99px; background:#2a2a2a; margin:16px 0 10px; overflow:hidden; }
  .bar { height:100%; background:#1ed760; width:0%; transition:width .3s ease; }
  .count { color:#b3b3b3; font-size:15px; margin-bottom:26px; }
  a.join { display:block; width:100%; padding:15px 20px; border-radius:999px; background:#fff; color:#000; font-size:16px; font-weight:700; text-decoration:none; }
  .hint { color:#8a8a8a; font-size:13px; margin-top:14px; line-height:1.5; }
</style></head>
<body><div class="card">
  <div class="kicker">Ultimate Spotify</div>
  <h1 id="title">…</h1>
  <div class="artist" id="artist"></div>
  <button class="bigbtn" id="voteBtn" onclick="vote()">⏭ Song überspringen</button>
  <div class="progress"><div class="bar" id="bar"></div></div>
  <div class="count" id="count"></div>
  ${jamUrl ? `<a class="join" href="${jamUrl}">Spotify Jam beitreten</a>` : ''}
  <div class="hint">Tipp: Erst dem Jam beitreten und Songs hinzufügen,<br>dann hier für den Skip abstimmen.</div>
</div>
<script>
  var token = localStorage.getItem('us-vote-token');
  if (!token) { token = 'v' + Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('us-vote-token', token); }
  var state = null;
  function votedHere() { return state && state.trackUri && state.votedFor === state.trackUri; }
  function render() {
    if (!state) return;
    document.getElementById('title').textContent = state.title || 'Kein Song läuft';
    document.getElementById('artist').textContent = state.artist || '';
    var pct = state.needed > 0 ? Math.min(100, Math.round(state.votes / state.needed * 100)) : 0;
    document.getElementById('bar').style.width = pct + '%';
    document.getElementById('count').textContent = state.votes + ' / ' + state.needed + ' Stimmen';
    var btn = document.getElementById('voteBtn');
    if (votedHere()) { btn.disabled = true; btn.textContent = '✓ Du hast abgestimmt'; }
    else { btn.disabled = false; btn.textContent = '⏭ Song überspringen'; }
  }
  async function poll() {
    try {
      var res = await fetch('/api/state?token=' + encodeURIComponent(token));
      state = await res.json();
      render();
    } catch (e) { /* offline – nächster Poll versucht es erneut */ }
  }
  async function vote() {
    try {
      state = await (await fetch('/api/vote', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ token: token }) })).json();
      render();
    } catch (e) { poll(); }
  }
  poll(); setInterval(poll, 2500);
</script>
</body></html>`

export class VoteServer {
  private server: HttpServer | null = null
  private port = 8899
  private tracker = new VoteTracker(3)
  private readonly deps: Deps

  constructor(deps: Deps) {
    this.deps = deps
  }

  get running(): boolean {
    return this.server !== null
  }

  get url(): string | null {
    if (!this.server) return null
    const lan = pickLanAddress(networkInterfaces())
    return `http://${lan ?? '127.0.0.1'}:${this.port}/`
  }

  getInfo(): VoteServerInfo {
    return {
      running: this.running,
      url: this.url,
      votes: this.tracker.count,
      needed: this.tracker.neededCount
    }
  }

  setNeeded(needed: number): void {
    this.tracker.setNeeded(needed)
  }

  /** Aus Bridge-Updates aufrufen: Stimmen bei Trackwechsel zurücksetzen. */
  onBridgeState(state: BridgeState | null): void {
    const uri = state?.playback?.track?.uri ?? ''
    const before = this.tracker.count
    this.tracker.onTrackChange(uri)
    if (uri && this.tracker.count !== before) this.deps.onChanged()
  }

  async start(): Promise<void> {
    if (this.server) return
    const server = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.port, '0.0.0.0', () => resolve())
    }).catch(async () => {
      // Port belegt → freien Port nehmen.
      this.port = 0
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '0.0.0.0', () => resolve())
      })
      const addr = server.address()
      if (addr && typeof addr === 'object') this.port = addr.port
    })
    this.server = server
  }

  stop(): void {
    this.server?.close()
    this.server = null
  }

  private stateJson(token: string): string {
    const playback = this.deps.getState()?.playback
    const track = playback?.track ?? null
    return JSON.stringify({
      title: track?.name ?? null,
      artist: track ? track.artists.join(', ') : null,
      trackUri: track?.uri ?? null,
      votes: this.tracker.count,
      needed: this.tracker.neededCount,
      votedFor: token && this.tracker.hasVoted(token) ? (track?.uri ?? null) : null
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const sendJson = (code: number, payload: string): void => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(payload)
    }

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(VOTE_PAGE(this.deps.getJamUrl()))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      sendJson(200, this.stateJson(url.searchParams.get('token') ?? ''))
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/vote') {
      let raw = ''
      for await (const chunk of req) raw += String(chunk)
      let token = ''
      try {
        token = (JSON.parse(raw) as { token?: string }).token ?? ''
      } catch {
        token = ''
      }
      const state = this.deps.getState()
      const uri = state?.playback?.track?.uri ?? ''
      if (!uri) {
        sendJson(400, JSON.stringify({ error: 'no-track' }))
        return
      }
      this.tracker.onTrackChange(uri)
      const result = this.tracker.vote(token)
      if (result.shouldSkip) {
        this.deps.onSkip()
        // Stimmen verbraucht – nächster Track startet bei 0.
        this.tracker.onTrackChange('')
      }
      this.deps.onChanged()
      sendJson(200, this.stateJson(token))
      return
    }

    res.writeHead(404).end('Not found')
  }
}
