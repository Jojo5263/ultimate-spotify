/**
 * SkipService – ersetzt den früheren VoteSkipManager.
 *
 * Es gibt kein Voting mehr: Der Skip-Button skippt sofort. Dieser Service
 * kümmert sich nur noch um:
 * - den Host-Skip-Guard (aktiviert/PIN-Entsperrung),
 * - den Jam-Skip-Guard (externe Skips zurückrollen),
 * - die Markierung interner Skips (App/Fade), damit der Guard eigene
 *   Skips nicht fälschlich zurückrollt.
 *
 * Reine Logik mit injizierbarer Uhr (testbar); das eigentliche
 * `skipToNext` führt der Main-Prozess aus.
 */

export type SkipGuardSettings = {
  hostSkipEnabled: boolean
  hostProtection: 'none' | 'pin'
  /** Externe Skips (z. B. aus Spotify Jam) zurückrollen statt akzeptieren. */
  jamSkipGuardEnabled: boolean
}

export const DEFAULT_SKIP_GUARD_SETTINGS: SkipGuardSettings = {
  hostSkipEnabled: true,
  hostProtection: 'none',
  jamSkipGuardEnabled: true
}

export type RollbackInstruction = {
  trackId: string
  positionMs: number
  /** Der fälschlich gestartete Track (für Abbruch-/Sync-Prüfungen). */
  fromTrackId: string
}

export type TrackChangeInput = {
  newTrackId: string
  prevTrackId: string | null
  prevPlayedMs: number
  prevDurationMs: number
  prevPositionMs: number
}

const INTERNAL_SKIP_WINDOW_MS = 8000

export class SkipService {
  private settings: SkipGuardSettings = { ...DEFAULT_SKIP_GUARD_SETTINGS }
  private readonly now: () => number

  private seq = 0
  private currentInstanceId: string | null = null
  private currentTrackId: string | null = null
  private readonly undoneInstances = new Set<string>()
  private lastRollback: { trackId: string; at: number } | null = null

  private internalSkipFromUri: string | null = null
  private internalSkipAt = 0

  private hostUnlockedUntil = 0

  constructor(now: () => number = () => Date.now()) {
    this.now = now
  }

  configure(partial: Partial<SkipGuardSettings>): void {
    this.settings = { ...this.settings, ...partial }
  }

  /** Neuer Durchlauf (Trackwechsel/Repeat): frische Instanz vergeben. */
  beginInstance(trackId: string): string {
    this.seq += 1
    this.currentInstanceId = `${trackId}:${this.now()}:${this.seq}`
    this.currentTrackId = trackId
    return this.currentInstanceId
  }

  get currentUri(): string | null {
    return this.currentTrackId
  }

  /**
   * Von der App selbst ausgelösten Skip vormerken (vor dem Senden des
   * Next-Befehls), damit die Trackwechsel-Klassifizierung ihn nicht als
   * externen Skip fehldeutet und zurückrollt.
   */
  markInternalSkip(fromUri: string | null): void {
    this.internalSkipFromUri = fromUri
    this.internalSkipAt = this.now()
  }

  /**
   * Zentraler Trackwechsel-Einstieg. Liefert eine Rollback-Anweisung,
   * wenn der Wechsel ein externer Early-Skip war und der Guard aktiv ist;
   * sonst null (interner Skip, natürlicher Übergang, Seek, Guard aus …).
   */
  handleTrackChange(args: TrackChangeInput): RollbackInstruction | null {
    const prevInstanceId = this.currentInstanceId
    const prevTrackId = args.prevTrackId
    const wasFirst = this.currentTrackId === null

    // Interner Skip (über diese App ausgelöst)?
    const internal =
      this.internalSkipFromUri !== null &&
      this.now() - this.internalSkipAt <= INTERNAL_SKIP_WINDOW_MS &&
      (prevTrackId === null || this.internalSkipFromUri === prevTrackId)
    this.internalSkipFromUri = null

    const duration = args.prevDurationMs
    const played = args.prevPlayedMs
    const natural = duration > 0 && (played >= duration * 0.9 || duration - played <= 8000)
    // Nur echte Trackwechsel sind externe Skips – ein Seek zurück im selben
    // Song ist eine legitime Nutzeraktion und wird nie zurückgerollt.
    const external =
      !wasFirst &&
      !natural &&
      played >= 3000 &&
      this.currentTrackId !== null &&
      this.currentTrackId === prevTrackId &&
      this.currentTrackId !== args.newTrackId

    const recentlyRolledBack =
      this.lastRollback !== null &&
      this.lastRollback.trackId === this.currentTrackId &&
      this.now() - this.lastRollback.at < 120000

    if (
      internal ||
      !external ||
      !this.settings.jamSkipGuardEnabled ||
      prevInstanceId === null ||
      this.undoneInstances.has(prevInstanceId) ||
      recentlyRolledBack
    ) {
      this.beginInstance(args.newTrackId)
      return null
    }

    this.undoneInstances.add(prevInstanceId)
    this.lastRollback = { trackId: prevTrackId as string, at: this.now() }
    if (this.undoneInstances.size > 200) {
      const oldest = this.undoneInstances.values().next().value
      if (oldest) this.undoneInstances.delete(oldest)
    }
    const rollback: RollbackInstruction = {
      trackId: prevTrackId as string,
      positionMs: Math.max(0, Math.round(args.prevPositionMs)),
      fromTrackId: args.newTrackId
    }
    // Instanz für den (fälschlich gestarteten) neuen Track anlegen; das
    // Zurückrollen selbst spielt der Aufrufer (Main) stumm über die Bühne.
    this.beginInstance(args.newTrackId)
    return rollback
  }

  /** Host-Session entsperren (PIN-Prüfung passiert im Main-Prozess davor). */
  setHostUnlocked(untilMs: number): void {
    this.hostUnlockedUntil = untilMs
  }

  isHostUnlocked(): boolean {
    return this.settings.hostProtection !== 'pin' || this.now() < this.hostUnlockedUntil
  }

  /** Darf ein Host-Sofortskip ausgeführt werden? (Ohne Voting.) */
  canHostSkip(): { ok: true } | { ok: false; error: string } {
    if (!this.settings.hostSkipEnabled) return { ok: false, error: 'host-disabled' }
    if (!this.isHostUnlocked()) return { ok: false, error: 'pin-required' }
    return { ok: true }
  }
}

export type SkipResult = {
  ok: boolean
  error?: string
}
