/**
 * VoteSkipManager – zentrale, UI-unabhängige Logik für Abstimmungs- und
 * Host-Skips. Source of Truth im Main-Prozess; die Schnittstelle ist
 * serialisierbar und per subscribe() an spätere Kanäle (Bot/Relay)
 * anbindbar, ohne dass sich Kernlogik oder UI ändern müssen.
 *
 * Garantien:
 * - Stimmen zählen pro playbackInstanceId (konkreter Durchlauf eines
 *   Songs), UUIDs sind idempotent (max. 1 Stimme pro Durchlauf).
 * - Verspätete Aktionen mit alter playbackInstanceId werden verworfen.
 * - Vote- und Host-Skip teilen sich einen synchronen Race-Guard:
 *   status wird VOR dem asynchronen Skip-Call auf 'skipping' gesetzt,
 *   gleichzeitige Auslöser rufen skipToNext() genau einmal auf.
 * - Schlägt der Skip-Call fehl, geht status zurück auf 'voting' und
 *   alle Stimmen bleiben erhalten.
 */

export type VoteSkipSettings = {
  enabled: boolean
  mode: 'fixed' | 'ratio'
  fixedThreshold: number
  ratio: number
  minVotes: number
  maxVotes: number
  activeUserTtlMs: number
  allowWithdraw: boolean
  hostSkipEnabled: boolean
  hostProtection: 'none' | 'pin'
  /** Externe Skips (z. B. aus Spotify Jam) zurückrollen statt akzeptieren. */
  jamSkipGuardEnabled: boolean
}

export const DEFAULT_VOTE_SETTINGS: VoteSkipSettings = {
  enabled: true,
  mode: 'fixed',
  fixedThreshold: 3,
  ratio: 0.5,
  minVotes: 1,
  maxVotes: 0,
  activeUserTtlMs: 12 * 60 * 1000,
  allowWithdraw: true,
  hostSkipEnabled: true,
  hostProtection: 'none',
  jamSkipGuardEnabled: true
}

export type VoteSnapshot = {
  playbackInstanceId: string | null
  trackId: string | null
  voters: number
  needed: number
  status: 'voting' | 'skipping' | 'skipped'
  skipReason?: 'vote' | 'host'
  triggeredAt?: number
  youVoted: boolean
  lastError?: string
}

export type VoteActionResult = {
  ok: boolean
  error?: string
  snapshot: VoteSnapshot
}

export type RollbackInstruction = {
  trackId: string
  positionMs: number
  /** Der fälschlich gestartete Track (für Abbruch-/Sync-Prüfungen). */
  fromTrackId: string
}

export type TrackChangeResult = {
  rollback: RollbackInstruction | null
  snapshot: VoteSnapshot
}

type Instance = {
  id: string
  trackId: string
  voters: Set<string>
  status: 'voting' | 'skipping' | 'skipped'
  skipReason?: 'vote' | 'host'
  triggeredAt?: number
}

const VOTE_COOLDOWN_MS = 750

export class VoteSkipManager {
  private settings: VoteSkipSettings = { ...DEFAULT_VOTE_SETTINGS }
  private instance: Instance | null = null
  private seq = 0
  private readonly lastSeen = new Map<string, number>()
  private readonly lastVoteAt = new Map<string, number>()
  private readonly listeners = new Set<(snapshot: VoteSnapshot) => void>()
  private hostUnlockedUntil = 0
  private lastError: string | undefined
  /** Instanzen, für die schon einmal zurückgerollt wurde (nur 1× pro Durchlauf). */
  private readonly undoneInstances = new Set<string>()
  /** Letzter Rollback (Track + Zeitpunkt) gegen Ping-Pong nach Wiederherstellung. */
  private lastRollback: { trackId: string; at: number } | null = null

  private readonly skipToNext: () => Promise<void>
  private readonly now: () => number

  constructor(deps: { skipToNext: () => Promise<void>; now?: () => number }) {
    this.skipToNext = deps.skipToNext
    this.now = deps.now ?? (() => Date.now())
  }

  configure(partial: Partial<VoteSkipSettings>): void {
    this.settings = { ...this.settings, ...partial }
    this.settings.fixedThreshold = Math.max(1, Math.round(this.settings.fixedThreshold))
    this.settings.minVotes = Math.max(1, Math.round(this.settings.minVotes))
    this.settings.ratio = Math.max(0.05, Math.min(1, this.settings.ratio))
    this.emit()
  }

  subscribe(listener: (snapshot: VoteSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    const snapshot = this.getSnapshot()
    for (const listener of this.listeners) listener(snapshot)
  }

  /** Neuer Durchlauf (Trackwechsel/Repeat): frische Instanz, 0 Stimmen. */
  onTrackStarted(trackId: string): VoteSnapshot {
    this.seq += 1
    this.instance = {
      id: `${trackId}:${this.now()}:${this.seq}`,
      trackId,
      voters: new Set(),
      status: 'voting'
    }
    this.lastError = undefined
    this.emit()
    return this.getSnapshot()
  }

  private activeUserCount(): number {
    const cutoff = this.now() - this.settings.activeUserTtlMs
    for (const [uuid, seen] of this.lastSeen) {
      if (seen < cutoff) this.lastSeen.delete(uuid)
    }
    return this.lastSeen.size
  }

  private computeNeeded(): number {
    if (this.settings.mode === 'fixed') return Math.max(1, this.settings.fixedThreshold)
    const active = this.activeUserCount()
    const raw = Math.ceil(active * this.settings.ratio)
    const capped = this.settings.maxVotes > 0 ? Math.min(raw, this.settings.maxVotes) : raw
    return Math.max(1, this.settings.minVotes, capped)
  }

  heartbeat(uuid: string): void {
    const clean = uuid?.trim()
    if (clean) this.lastSeen.set(clean, this.now())
  }

  getSnapshot(uuid?: string): VoteSnapshot {
    const inst = this.instance
    return {
      playbackInstanceId: inst?.id ?? null,
      trackId: inst?.trackId ?? null,
      voters: inst?.voters.size ?? 0,
      needed: this.computeNeeded(),
      status: inst?.status ?? 'voting',
      skipReason: inst?.skipReason,
      triggeredAt: inst?.triggeredAt,
      youVoted: Boolean(uuid && inst?.voters.has(uuid.trim())),
      lastError: this.lastError
    }
  }

  private fail(error: string, uuid?: string): VoteActionResult {
    return { ok: false, error, snapshot: this.getSnapshot(uuid) }
  }

  /**
   * Reguläre Stimme eines Gastes/Nutzers. Bei allowWithdraw toggelt ein
   * erneuter Klick die Stimme zurück. Ohne aktiviertes Voting (enabled=false)
   * verhält sich der Button wie ein normaler Sofort-Skip.
   */
  vote(args: { uuid: string; playbackInstanceId: string }): VoteActionResult {
    const uuid = args.uuid?.trim() ?? ''
    if (!uuid) return this.fail('invalid-uuid')
    this.heartbeat(uuid)
    const inst = this.instance
    if (!inst) return this.fail('no-playback')
    if (args.playbackInstanceId !== inst.id) return this.fail('stale-instance', uuid)
    if (inst.status !== 'voting') return this.fail('already-skipping', uuid)

    if (!this.settings.enabled) {
      void this.triggerSkip('vote')
      return { ok: true, snapshot: this.getSnapshot(uuid) }
    }

    const now = this.now()
    const lastVote = this.lastVoteAt.get(uuid) ?? 0
    if (now - lastVote < VOTE_COOLDOWN_MS) return this.fail('cooldown', uuid)
    this.lastVoteAt.set(uuid, now)

    if (inst.voters.has(uuid)) {
      if (!this.settings.allowWithdraw) return this.fail('withdraw-disabled', uuid)
      inst.voters.delete(uuid)
      this.emit()
      return { ok: true, snapshot: this.getSnapshot(uuid) }
    }

    inst.voters.add(uuid)
    if (inst.voters.size >= this.computeNeeded()) {
      void this.triggerSkip('vote')
    } else {
      this.emit()
    }
    return { ok: true, snapshot: this.getSnapshot(uuid) }
  }

  withdraw(args: { uuid: string; playbackInstanceId: string }): VoteActionResult {
    const uuid = args.uuid?.trim() ?? ''
    if (!uuid) return this.fail('invalid-uuid')
    const inst = this.instance
    if (!inst) return this.fail('no-playback')
    if (args.playbackInstanceId !== inst.id) return this.fail('stale-instance', uuid)
    if (!this.settings.allowWithdraw) return this.fail('withdraw-disabled', uuid)
    inst.voters.delete(uuid)
    this.emit()
    return { ok: true, snapshot: this.getSnapshot(uuid) }
  }

  /** Host-Session entsperren (PIN-Prüfung passiert im Main-Prozess davor). */
  setHostUnlocked(untilMs: number): void {
    this.hostUnlockedUntil = untilMs
  }

  isHostUnlocked(): boolean {
    return this.settings.hostProtection !== 'pin' || this.now() < this.hostUnlockedUntil
  }

  /**
   * Autorisierter Sofort-Skip. Erlaubt nur, wenn Host-Skip aktiviert ist
   * und (bei PIN-Schutz) eine gültige Entsperrung vorliegt. Ein vom Client
   * behauptetes isHost-Flag wird hier bewusst nicht akzeptiert.
   */
  forceSkipByHost(args: { playbackInstanceId: string }): VoteActionResult {
    if (!this.settings.hostSkipEnabled) return this.fail('host-disabled')
    if (!this.isHostUnlocked()) return this.fail('pin-required')
    const inst = this.instance
    if (!inst) return this.fail('no-playback')
    if (args.playbackInstanceId !== inst.id) return this.fail('stale-instance')
    if (inst.status !== 'voting') return this.fail('already-skipping')
    void this.triggerSkip('host')
    return { ok: true, snapshot: this.getSnapshot() }
  }

  /**
   * Interner Fortlauf am Trackende (z. B. Auto-Fade): kein User-Skip,
   * nutzt aber denselben atomaren Guard gegen Doppel-Auslösungen.
   */
  async advanceNatural(): Promise<boolean> {
    const inst = this.instance
    if (!inst || inst.status !== 'voting') return false
    return this.triggerSkip(null)
  }

  /**
   * Zentraler Trackwechsel-Einstieg (wird vom Main-Prozess bei jedem
   * erkannten Wechsel gefüttert). Klassifiziert das Ende des vorigen
   * Durchlaufs und liefert ggf. eine Rollback-Anweisung für externe
   * (d. h. nicht über diese App ausgelöste) Skips.
   */
  handleTrackChange(args: {
    newTrackId: string
    prevTrackId: string | null
    prevPlayedMs: number
    prevDurationMs: number
    prevPositionMs: number
  }): TrackChangeResult {
    const inst = this.instance

    // Intern ausgelöst (Vote/Host/Fade) oder noch keine Instanz: normal rotieren.
    if (!inst || inst.status !== 'voting') {
      this.onTrackStarted(args.newTrackId)
      return { rollback: null, snapshot: this.getSnapshot() }
    }

    const duration = args.prevDurationMs
    const played = args.prevPlayedMs
    const natural =
      duration > 0 && (played >= duration * 0.9 || duration - played <= 8000)
    // Nur echte Trackwechsel sind externe Skips – ein Seek zurück im selben
    // Song ist eine legitime Nutzeraktion und wird nie zurückgerollt.
    const external =
      !natural &&
      played >= 3000 &&
      inst.trackId === args.prevTrackId &&
      inst.trackId !== args.newTrackId

    const recentlyRolledBack =
      this.lastRollback !== null &&
      this.lastRollback.trackId === inst.trackId &&
      this.now() - this.lastRollback.at < 120000
    if (
      !this.settings.jamSkipGuardEnabled ||
      !external ||
      this.undoneInstances.has(inst.id) ||
      recentlyRolledBack
    ) {
      this.onTrackStarted(args.newTrackId)
      return { rollback: null, snapshot: this.getSnapshot() }
    }

    this.undoneInstances.add(inst.id)
    this.lastRollback = { trackId: inst.trackId, at: this.now() }
    if (this.undoneInstances.size > 200) {
      const oldest = this.undoneInstances.values().next().value
      if (oldest) this.undoneInstances.delete(oldest)
    }
    const rollback: RollbackInstruction = {
      trackId: inst.trackId,
      positionMs: Math.max(0, Math.round(args.prevPositionMs)),
      fromTrackId: args.newTrackId
    }
    // Instanz für den (fälschlich gestarteten) neuen Track anlegen; das
    // Zurückrollen selbst spielt der Aufrufer (Main) stumm über die Bühne.
    this.onTrackStarted(args.newTrackId)
    return { rollback, snapshot: this.getSnapshot() }
  }

  private async triggerSkip(reason: 'vote' | 'host' | null): Promise<boolean> {
    const inst = this.instance
    if (!inst || inst.status !== 'voting') return false
    // Synchron setzen, BEVOR asynchron geskippt wird (Race-Guard).
    inst.status = 'skipping'
    inst.skipReason = reason ?? undefined
    inst.triggeredAt = this.now()
    this.lastError = undefined
    this.emit()
    try {
      await this.skipToNext()
      inst.status = 'skipped'
      this.emit()
      return true
    } catch (err) {
      // Fehlerfall: zurück auf 'voting', Stimmen bleiben erhalten.
      inst.status = 'voting'
      inst.skipReason = undefined
      inst.triggeredAt = undefined
      this.lastError = err instanceof Error ? err.message : 'skip failed'
      this.emit()
      return false
    }
  }
}
