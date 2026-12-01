// Automation records: sessions, their grants and takeovers, the windows a person keeps to
// themselves, and the activity log. Each change is one statement or one transaction; prompts are
// not records, and live with the service that waits for their answers.
import { randomUUID } from 'node:crypto'
import {
  AUTOMATION_ROW_CAP_MS,
  AUTOMATION_ROW_QUIET_MS,
  readableName,
  type AutomationAccess,
  type AutomationActivityRow,
  type AutomationEndReason,
  type AutomationEvent,
  type AutomationGrant,
  type AutomationLogRow,
  type AutomationLogTarget,
  type AutomationPrompt,
  type AutomationReleaseReason,
  type AutomationSessionView,
  type AutomationSummary,
  type AutomationTakeover,
  type AutomationTrust,
  type AutomationView,
  type AutomationWindow,
} from '../shared/automation.ts'
import type { Page } from '../shared/paging.ts'
import type { AutomationSettings } from '../shared/settings.ts'
import { continueSequence, nextSequence } from './sequence.ts'
import type { Store } from './state.ts'

// Sessions, grants and takeovers each keep the server's sequence (`seq`) when they were made: a
// listing that began before that cannot speak of them. Their times are for people and for idling.
export const AUTOMATION_SCHEMA = [
  // A session started from a pane (its runtime's address), else from outside any pane ('').
  "CREATE TABLE IF NOT EXISTS automation_sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, source_id TEXT NOT NULL, window_id TEXT, pane TEXT NOT NULL, trust TEXT NOT NULL DEFAULT 'none' CHECK(trust IN ('none','read','readwrite')), created_at INTEGER NOT NULL, active_at INTEGER NOT NULL, seq INTEGER NOT NULL)",
  // Grants and takeovers keep the names their window had, which the log says when they end.
  "CREATE TABLE IF NOT EXISTS automation_grants (session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, source_id TEXT NOT NULL, window_id TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('read','take')), connection TEXT NOT NULL, window TEXT NOT NULL, granted_at INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(session_id,source_id,window_id,access))",
  // One session at most holds a window; the session's end releases it.
  // `once`: a person allowed this one take, which no later change of the session's rights undoes.
  'CREATE TABLE IF NOT EXISTS automation_takeovers (source_id TEXT NOT NULL, window_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, taken_at INTEGER NOT NULL, active_at INTEGER NOT NULL, connection TEXT NOT NULL, window TEXT NOT NULL, seq INTEGER NOT NULL, once INTEGER NOT NULL, PRIMARY KEY(source_id,window_id))',
  'CREATE TABLE IF NOT EXISTS automation_exclusive (source_id TEXT NOT NULL, window_id TEXT NOT NULL, since INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(source_id,window_id))',
  // The boot of each connection's terminal server, where its runtime names one, as the newest
  // listing (by the sequence its read began at) said: records of another boot are of other windows.
  'CREATE TABLE IF NOT EXISTS automation_boots (source_id TEXT PRIMARY KEY, boot TEXT NOT NULL, read INTEGER NOT NULL)',
  // A row's body holds its counts or its event; names are those of when it was written. Its actor
  // is who it is about (see `actorOf`), its session the latest of them, which the page links to.
  "CREATE TABLE IF NOT EXISTS automation_log (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, session_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('activity','event')), started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, body TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS automation_log_actor ON automation_log(actor, kind, ended_at)',
  'CREATE INDEX IF NOT EXISTS automation_log_ended ON automation_log(ended_at)',
  // Why the latest sessions to end did, which their CLIs are told.
  'CREATE TABLE IF NOT EXISTS automation_ended (session_id TEXT PRIMARY KEY, reason TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS automation_dropped (id INTEGER PRIMARY KEY CHECK(id = 0), count INTEGER NOT NULL)',
]

interface SessionRow {
  id: string
  name: string
  sourceId: string
  windowId?: string
  pane: string
  trust: AutomationTrust
  createdAt: number
  activeAt: number
  /** The server's sequence when it started. */
  seq: number
}
const sessionOf = (row: Record<string, unknown>): SessionRow => ({
  id: String(row.id),
  name: String(row.name),
  sourceId: String(row.source_id),
  ...(row.window_id ? { windowId: String(row.window_id) } : {}),
  pane: String(row.pane),
  trust: row.trust as AutomationTrust,
  createdAt: Number(row.created_at),
  activeAt: Number(row.active_at),
  seq: Number(row.seq),
})
const windowKey = (window: AutomationWindow) => `${window.sourceId}/${window.windowId}`
const sameTarget = (a?: AutomationWindow, b?: AutomationWindow) =>
  a?.sourceId === b?.sourceId && a?.windowId === b?.windowId

/**
 * A session's name: one line of readable text, never empty. Controls, format characters (which
 * reorder text) and line breaks become spaces, so a name cannot pass for another in a prompt.
 */
export function sessionName(value: string | undefined, fallback: string) {
  return (readableName(value ?? '') || readableName(fallback)).slice(0, 100)
}
/**
 * Who a log row is about: the place a session runs from, which its CLI cannot choose, a pane of a
 * connection or the connection outside any pane. A place starts sessions as it pleases, under any
 * name, so its rows are its own whichever session it runs now; the name is only what they show.
 */
const actorOf = (session: SessionRow) => JSON.stringify([session.sourceId, session.pane])
/** How every actor of a connection begins. */
const actorsOf = (sourceId: string) => JSON.stringify([sourceId]).slice(0, -1) + ','
/** How many ended sessions are remembered: a pane may start one after another without end. */
const ENDED_KEPT = 1000
/** A takeover with the names its window had when it was taken, and the sequence it was taken at. */
type HeldWindow = AutomationTakeover & AutomationLogTarget & { seq: number; once: boolean }
const targetOf = (row: Record<string, unknown>): AutomationLogTarget => ({
  sourceId: String(row.source_id),
  windowId: String(row.window_id),
  connection: String(row.connection),
  window: String(row.window),
})

export class AutomationRecords {
  /** Moves with every change, so the Automation page knows to fetch again. */
  revision = 0
  /** Requests waiting for a person; owned by the service, shown in the shared state. */
  prompts: AutomationPrompt[] = []

  private publishing?: ReturnType<typeof setTimeout>
  /** Why takeovers ended since the service last asked, by `sourceId/windowId`. */
  private released = new Map<string, AutomationReleaseReason>()

  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {
    // Records kept from before a restart stay older than every listing read after it.
    continueSequence(
      Number(
        this.db
          .prepare(
            'SELECT MAX(seq) AS seq FROM (SELECT seq FROM automation_sessions UNION ALL SELECT seq FROM automation_grants UNION ALL SELECT seq FROM automation_takeovers UNION ALL SELECT seq FROM automation_exclusive UNION ALL SELECT read AS seq FROM automation_boots)',
          )
          .get()?.seq ?? 0,
      ),
    )
  }

  private get db() {
    return this.store.db
  }
  private changed() {
    this.revision++
    this.store.publish()
  }
  /** Some records changed while the caller publishes later, inside a change of its own. */
  touched() {
    this.revision++
  }

  summary(): AutomationSummary {
    return {
      revision: this.revision,
      count: Number(this.db.prepare('SELECT COUNT(*) AS n FROM automation_sessions').get()!.n),
      prompts: this.prompts,
    }
  }

  // Sessions.
  sessions(): SessionRow[] {
    return this.db
      .prepare('SELECT * FROM automation_sessions ORDER BY created_at')
      .all()
      .map(sessionOf)
  }
  session(id: string): SessionRow | undefined {
    const row = this.db.prepare('SELECT * FROM automation_sessions WHERE id=?').get(id)
    return row ? sessionOf(row) : undefined
  }
  /** The sessions started from a pane of a connection, or with '' from outside any pane. */
  sessionsFrom(sourceId: string, pane: string): SessionRow[] {
    return this.sessions().filter(
      (session) => session.sourceId === sourceId && session.pane === pane,
    )
  }
  /** Why a session ended, of the latest that did. */
  endedBecause(sessionId: string): AutomationEndReason | undefined {
    const row = this.db
      .prepare('SELECT reason FROM automation_ended WHERE session_id=?')
      .get(sessionId)
    return row ? (row.reason as AutomationEndReason) : undefined
  }
  /**
   * A pane has one session: starting another there ends the one before, and nothing a person
   * allowed it carries over. Outside any pane, sessions are told apart by their ids.
   */
  start(name: string, sourceId: string, windowId: string | undefined, pane: string): SessionRow {
    if (pane)
      this.end(
        (session) => session.sourceId === sourceId && session.pane === pane,
        'replaced',
        false,
      )
    const now = this.now()
    const session: SessionRow = {
      id: randomUUID(),
      name,
      sourceId,
      ...(windowId ? { windowId } : {}),
      pane,
      trust: 'none',
      createdAt: now,
      activeAt: now,
      seq: nextSequence(),
    }
    this.db
      .prepare(
        'INSERT INTO automation_sessions(id,name,source_id,window_id,pane,trust,created_at,active_at,seq) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(session.id, name, sourceId, windowId ?? null, pane, 'none', now, now, session.seq)
    this.log(session, undefined, { event: 'start' })
    this.changed()
    return session
  }
  /** A request used the session: it stays alive, as does any takeover of this window. */
  active(session: SessionRow, window?: AutomationWindow) {
    const now = this.now()
    this.db.prepare('UPDATE automation_sessions SET active_at=? WHERE id=?').run(now, session.id)
    if (window)
      this.db
        .prepare(
          'UPDATE automation_takeovers SET active_at=? WHERE source_id=? AND window_id=? AND session_id=?',
        )
        .run(now, window.sourceId, window.windowId, session.id)
  }
  setTrust(id: string, trust: AutomationTrust, log = true): boolean {
    const session = this.session(id)
    if (!session || session.trust === trust) return !!session
    this.db.prepare('UPDATE automation_sessions SET trust=? WHERE id=?').run(trust, id)
    if (log) this.log(session, undefined, { event: 'trust', trust })
    this.changed()
    return true
  }
  /** Ends sessions, releasing their takeovers: those ended, and the windows released. */
  end(
    matches: (session: SessionRow) => boolean,
    reason: AutomationEndReason,
    publish = true,
  ): { ended: SessionRow[]; released: AutomationWindow[] } {
    const ending = this.sessions().filter(matches)
    if (!ending.length) return { ended: [], released: [] }
    const released: AutomationWindow[] = []
    for (const session of ending) {
      for (const takeover of this.takeovers().filter((item) => item.sessionId === session.id)) {
        this.log(session, takeover, { event: 'release', reason: 'ended' })
        this.released.set(windowKey(takeover), 'ended')
        released.push(takeover)
      }
      this.log(session, undefined, { event: 'end', reason })
      this.db.prepare('DELETE FROM automation_sessions WHERE id=?').run(session.id)
      this.db
        .prepare('INSERT INTO automation_ended(session_id,reason) VALUES(?,?)')
        .run(session.id, reason)
      this.db
        .prepare(
          'DELETE FROM automation_ended WHERE rowid IN (SELECT rowid FROM automation_ended ORDER BY rowid DESC LIMIT -1 OFFSET ?)',
        )
        .run(ENDED_KEPT)
    }
    if (publish) this.changed()
    else this.touched()
    return { ended: ending, released }
  }

  // Grants.
  grants(sessionId: string): Array<AutomationGrant & AutomationLogTarget> {
    return this.db
      .prepare('SELECT * FROM automation_grants WHERE session_id=? ORDER BY rowid')
      .all(sessionId)
      .map((row) => ({ ...targetOf(row), access: row.access as AutomationAccess }))
  }
  /** A take grant also lets the session read the window. */
  granted(sessionId: string, window: AutomationWindow, access: AutomationAccess): boolean {
    return this.grants(sessionId).some(
      (grant) => sameTarget(grant, window) && (grant.access === access || grant.access === 'take'),
    )
  }
  grant(sessionId: string, target: AutomationLogTarget, access: AutomationAccess) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO automation_grants(session_id,source_id,window_id,access,connection,window,granted_at,seq) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(
        sessionId,
        target.sourceId,
        target.windowId,
        access,
        target.connection,
        target.window,
        this.now(),
        nextSequence(),
      )
    this.changed()
  }
  revokeGrant(sessionId: string, window: AutomationWindow, access: AutomationAccess): boolean {
    const session = this.session(sessionId)
    const grant = this.grants(sessionId).find(
      (item) => sameTarget(item, window) && item.access === access,
    )
    if (!session || !grant) return false
    this.db
      .prepare(
        'DELETE FROM automation_grants WHERE session_id=? AND source_id=? AND window_id=? AND access=?',
      )
      .run(sessionId, window.sourceId, window.windowId, access)
    this.log(session, grant, { event: 'grant-revoked', access })
    this.changed()
    return true
  }

  // Takeovers.
  takeovers(): HeldWindow[] {
    return this.db
      .prepare(
        'SELECT t.*, s.name FROM automation_takeovers t JOIN automation_sessions s ON s.id=t.session_id ORDER BY t.taken_at',
      )
      .all()
      .map((row) => ({
        ...targetOf(row),
        sessionId: String(row.session_id),
        name: String(row.name),
        takenAt: Number(row.taken_at),
        seq: Number(row.seq),
        once: !!row.once,
      }))
  }
  takeover(window: AutomationWindow): HeldWindow | undefined {
    return this.takeovers().find((item) => sameTarget(item, window))
  }
  /** Why takeovers ended since this was last asked, which the service follows on every change. */
  releasedSince(): ReadonlyMap<string, AutomationReleaseReason> {
    const released = this.released
    this.released = new Map()
    return released
  }
  /**
   * Takes the window for the session, unless another session or a person holds it; `once` when
   * a person allowed only this take.
   */
  take(
    session: SessionRow,
    target: AutomationLogTarget,
    once = false,
  ): 'taken' | 'exclusive' | HeldWindow {
    if (this.exclusive(target)) return 'exclusive'
    const held = this.takeover(target)
    if (held && held.sessionId !== session.id) return held
    if (!held) {
      const now = this.now()
      this.db
        .prepare(
          'INSERT INTO automation_takeovers(source_id,window_id,session_id,taken_at,active_at,connection,window,seq,once) VALUES(?,?,?,?,?,?,?,?,?)',
        )
        .run(
          target.sourceId,
          target.windowId,
          session.id,
          now,
          now,
          target.connection,
          target.window,
          nextSequence(),
          once ? 1 : 0,
        )
      this.log(session, target, { event: 'take' })
      this.changed()
    }
    return 'taken'
  }
  /** Releases the window; with a session, only that session's takeover. */
  release(window: AutomationWindow, reason: AutomationReleaseReason, sessionId?: string): boolean {
    return this.releaseAll([window], reason, sessionId)
  }
  /** Releases these windows as one change. */
  releaseAll(
    windows: readonly AutomationWindow[],
    reason: AutomationReleaseReason,
    sessionId?: string,
  ): boolean {
    let released = false
    for (const window of windows) released = this.releaseRow(window, reason, sessionId) || released
    if (released) this.changed()
    return released
  }
  /**
   * Canvas lost what it knew of a connection's terminals, which may now be others with the same
   * ids: its sessions end, and every right on its windows goes, whichever session held it. A
   * person's marks stay: at worst they keep automation from a window that reuses an id.
   */
  lose(sourceId: string): boolean {
    let changed = !!this.end((session) => session.sourceId === sourceId, 'lost', false).ended.length
    for (const takeover of this.takeovers())
      if (takeover.sourceId === sourceId) changed = this.releaseRow(takeover, 'lost') || changed
    changed =
      this.db.prepare('DELETE FROM automation_grants WHERE source_id=?').run(sourceId).changes >
        0 || changed
    if (changed) this.changed()
    return changed
  }
  /** The connections any session, grant or takeover refers to. */
  referenced(): Set<string> {
    return new Set(
      this.db
        .prepare(
          'SELECT source_id FROM automation_sessions UNION SELECT source_id FROM automation_grants UNION SELECT source_id FROM automation_takeovers',
        )
        .all()
        .map((row) => String(row.source_id)),
    )
  }
  private releaseRow(
    window: AutomationWindow,
    reason: AutomationReleaseReason,
    sessionId?: string,
  ): boolean {
    const held = this.takeover(window)
    if (!held || (sessionId && held.sessionId !== sessionId)) return false
    this.db
      .prepare('DELETE FROM automation_takeovers WHERE source_id=? AND window_id=?')
      .run(window.sourceId, window.windowId)
    this.released.set(windowKey(window), reason)
    const session = this.session(held.sessionId)
    if (session) this.log(session, held, { event: 'release', reason })
    return true
  }
  /** Takeovers whose session has not used the window for this long, oldest first. */
  idleTakeovers(idleMs: number): AutomationWindow[] {
    return this.db
      .prepare('SELECT source_id, window_id FROM automation_takeovers WHERE active_at<=?')
      .all(this.now() - idleMs)
      .map((row) => ({ sourceId: String(row.source_id), windowId: String(row.window_id) }))
  }

  // Windows a person keeps to themselves.
  /** The windows people keep to themselves. */
  exclusiveWindows(): AutomationWindow[] {
    return this.db
      .prepare('SELECT source_id, window_id FROM automation_exclusive ORDER BY since')
      .all()
      .map((row) => ({ sourceId: String(row.source_id), windowId: String(row.window_id) }))
  }
  exclusive(window: AutomationWindow): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM automation_exclusive WHERE source_id=? AND window_id=?')
      .get(window.sourceId, window.windowId)
  }
  /**
   * A person keeps the window: any takeover ends at once, and with it the taking session's
   * permission to take it again. Ending only clears the mark.
   */
  setExclusive(window: AutomationWindow, on: boolean): boolean {
    if (!on) {
      const removed = this.db
        .prepare('DELETE FROM automation_exclusive WHERE source_id=? AND window_id=?')
        .run(window.sourceId, window.windowId).changes
      if (removed) this.changed()
      return removed > 0
    }
    // One change: no one is ever told the window is let go and not kept.
    const held = this.takeover(window)
    if (held) {
      this.releaseRow(window, 'revoked')
      this.db
        .prepare(
          "DELETE FROM automation_grants WHERE session_id=? AND source_id=? AND window_id=? AND access='take'",
        )
        .run(held.sessionId, window.sourceId, window.windowId)
    }
    this.db
      .prepare(
        'INSERT OR IGNORE INTO automation_exclusive(source_id,window_id,since,seq) VALUES(?,?,?,?)',
      )
      .run(window.sourceId, window.windowId, this.now(), nextSequence())
    this.changed()
    return held !== undefined
  }

  /**
   * What a connection listed, read from the server's sequence `read`: a session whose pane or
   * window it no longer has ends, and a takeover or grant of a window it no longer has goes, for a
   * number a runtime gives again names another. What was made after the read began has a higher
   * number, is newer than the listing, and stays. A person's own mark on a window ends only when
   * they end it.
   */
  observe(
    sourceId: string,
    listed: { windows: ReadonlySet<string>; panes: ReadonlySet<string>; boot?: string },
    read: number,
  ): boolean {
    // A new boot's windows are others, whatever ids it gives again: nothing made under the old
    // one applies, not even a person's mark, which was on a window that is gone.
    const rebooted = this.rebooted(sourceId, listed.boot, read)
    const gone = (windowId: string | undefined) =>
      !!windowId && (rebooted || !listed.windows.has(windowId))
    const closed = (session: SessionRow) =>
      gone(session.windowId) || (!!session.pane && (rebooted || !listed.panes.has(session.pane)))
    let changed = !!this.end(
      (session) => session.sourceId === sourceId && closed(session) && session.seq <= read,
      'terminal',
      false,
    ).ended.length
    for (const takeover of this.takeovers())
      if (takeover.sourceId === sourceId && gone(takeover.windowId) && takeover.seq <= read)
        changed = this.releaseRow(takeover, 'closed') || changed
    for (const row of this.db
      .prepare('SELECT DISTINCT window_id FROM automation_grants WHERE source_id=? AND seq<=?')
      .all(sourceId, read))
      if (gone(String(row.window_id)))
        changed =
          this.db
            .prepare('DELETE FROM automation_grants WHERE source_id=? AND window_id=? AND seq<=?')
            .run(sourceId, String(row.window_id), read).changes > 0 || changed
    if (rebooted)
      changed =
        this.db
          .prepare('DELETE FROM automation_exclusive WHERE source_id=? AND seq<=?')
          .run(sourceId, read).changes > 0 || changed
    if (changed) this.changed()
    return changed
  }
  /** Notes the boot a listing read at `read` names; true when it follows another. */
  private rebooted(sourceId: string, boot: string | undefined, read: number): boolean {
    if (!boot) return false
    const known = this.db
      .prepare('SELECT boot, read FROM automation_boots WHERE source_id=?')
      .get(sourceId)
    // A listing read before the one that named the boot known says nothing newer of it.
    if (known && (known.boot === boot || Number(known.read) > read)) return false
    this.db
      .prepare(
        'INSERT INTO automation_boots(source_id,boot,read) VALUES(?,?,?) ON CONFLICT(source_id) DO UPDATE SET boot=excluded.boot, read=excluded.read',
      )
      .run(sourceId, boot, read)
    return !!known
  }
  /** The windows closed through Canvas: their sessions end, and nothing of them stays. */
  removeWindows(sourceId: string, windowIds: readonly string[]): boolean {
    const closed = new Set(windowIds)
    let changed = !!this.end(
      (session) => session.sourceId === sourceId && closed.has(session.windowId ?? ''),
      'terminal',
      false,
    ).ended.length
    for (const windowId of closed) {
      changed = this.releaseRow({ sourceId, windowId }, 'closed') || changed
      for (const table of ['automation_grants', 'automation_exclusive'])
        changed =
          this.db
            .prepare(`DELETE FROM ${table} WHERE source_id=? AND window_id=?`)
            .run(sourceId, windowId).changes > 0 || changed
    }
    if (changed) this.touched()
    return changed
  }
  /**
   * A connection removed, or pointed elsewhere: every session from it ends, and nothing refers to
   * its windows, whose ids may name others there.
   */
  removeSource(sourceId: string, reason: 'connection' | 'changed' = 'connection') {
    this.end((session) => session.sourceId === sourceId, reason, false)
    for (const takeover of this.takeovers())
      if (takeover.sourceId === sourceId) this.releaseRow(takeover, 'closed')
    for (const table of ['automation_grants', 'automation_exclusive', 'automation_boots'])
      this.db.prepare(`DELETE FROM ${table} WHERE source_id=?`).run(sourceId)
    // Its pane ids may name other panes now: rows of the places it had are joined no more.
    const places = actorsOf(sourceId)
    this.db
      .prepare('UPDATE automation_log SET actor=session_id WHERE substr(actor,1,length(?))=?')
      .run(places, places)
    this.touched()
  }

  // The log.
  private settings(): AutomationSettings {
    return this.store.settings().automation
  }
  /** The actor's rows of this kind that what it does now may still join, newest first. */
  private openRows(session: SessionRow, kind: 'activity' | 'event', now: number) {
    return this.db
      .prepare(
        'SELECT id, body FROM automation_log WHERE actor=? AND kind=? AND ended_at>=? AND started_at>? ORDER BY ended_at DESC, id DESC',
      )
      .all(actorOf(session), kind, now - AUTOMATION_ROW_QUIET_MS, now - AUTOMATION_ROW_CAP_MS)
      .map((row) => ({ id: Number(row.id), body: JSON.parse(String(row.body)) }))
  }
  private insertRow(session: SessionRow, kind: 'activity' | 'event', now: number, body: object) {
    this.db
      .prepare(
        'INSERT INTO automation_log(actor,session_id,name,kind,started_at,ended_at,body) VALUES(?,?,?,?,?,?,?)',
      )
      .run(actorOf(session), session.id, session.name, kind, now, now, JSON.stringify(body))
    this.prune()
  }
  /** A row joined by what the session did now: it follows the session, the latest it is about. */
  private updateRow(session: SessionRow, id: number, now: number, body: object) {
    this.db
      .prepare('UPDATE automation_log SET session_id=?, name=?, ended_at=?, body=? WHERE id=?')
      .run(session.id, session.name, now, JSON.stringify(body), id)
  }
  /**
   * An authorization event. The same one from the same actor on the same terminal within a row's
   * time window adds to that row's count, whatever came between: an actor repeating itself, as a
   * pane starting session after session, fills one row.
   */
  log(session: SessionRow, target: AutomationLogTarget | undefined, event: AutomationEvent) {
    const now = this.now()
    const key = (value: object) => JSON.stringify({ ...value, target: undefined, count: undefined })
    const body = {
      ...event,
      ...(target
        ? {
            target: {
              sourceId: target.sourceId,
              windowId: target.windowId,
              connection: target.connection,
              window: target.window,
            },
          }
        : {}),
    }
    const same = this.openRows(session, 'event', now).find(
      (row) => key(row.body) === key(body) && sameTarget(row.body.target, target),
    )
    if (same) this.updateRow(session, same.id, now, { ...body, count: same.body.count + 1 })
    else this.insertRow(session, 'event', now, { ...body, count: 1 })
  }
  /** A read or a write on a terminal: counted in the actor's current row, never its content. */
  count(session: SessionRow, target: AutomationLogTarget, kind: 'reads' | 'writes') {
    const now = this.now()
    const [open] = this.openRows(session, 'activity', now)
    const terminals: AutomationActivityRow['terminals'] = open?.body.terminals ?? []
    let entry = terminals.find((item) => sameTarget(item, target))
    if (!entry)
      terminals.push(
        (entry = {
          sourceId: target.sourceId,
          windowId: target.windowId,
          connection: target.connection,
          window: target.window,
          reads: 0,
          writes: 0,
        }),
      )
    else Object.assign(entry, { connection: target.connection, window: target.window })
    entry[kind]++
    if (open) this.updateRow(session, open.id, now, { terminals })
    else this.insertRow(session, 'activity', now, { terminals })
    this.revision++
    // A busy session counts many times a second; the page hears of them once a second at most.
    this.publishing ??= setTimeout(() => {
      this.publishing = undefined
      this.store.publish()
    }, 1000)
    this.publishing.unref()
  }
  /** Keeps the newest rows within the row and age limits, counting what it lets go. */
  prune() {
    const { logRows, logDays } = this.settings()
    const old = this.db
      .prepare('DELETE FROM automation_log WHERE ended_at<?')
      .run(this.now() - logDays * 86_400_000).changes
    const over = this.db
      .prepare(
        'DELETE FROM automation_log WHERE id IN (SELECT id FROM automation_log ORDER BY ended_at DESC, id DESC LIMIT -1 OFFSET ?)',
      )
      .run(logRows).changes
    const dropped = Number(old) + Number(over)
    if (dropped)
      this.db
        .prepare(
          'INSERT INTO automation_dropped(id,count) VALUES(0,?) ON CONFLICT(id) DO UPDATE SET count=count+excluded.count',
        )
        .run(dropped)
  }
  dropped(): number {
    return Number(
      this.db.prepare('SELECT count FROM automation_dropped WHERE id=0').get()?.count ?? 0,
    )
  }
  logRows(): AutomationLogRow[] {
    return this.db
      .prepare(
        'SELECT l.*, s.id IS NOT NULL AS live FROM automation_log l LEFT JOIN automation_sessions s ON s.id=l.session_id ORDER BY l.ended_at DESC, l.id DESC',
      )
      .all()
      .map(
        (row) =>
          ({
            id: Number(row.id),
            sessionId: String(row.session_id),
            name: String(row.name),
            kind: row.kind,
            from: Number(row.started_at),
            to: Number(row.ended_at),
            live: !!row.live,
            ...JSON.parse(String(row.body)),
          }) as AutomationLogRow,
      )
  }
  view(): AutomationView {
    return { log: this.logRows(), dropped: this.dropped() }
  }
  /** Sessions a page at a time, the latest first; with `focus`, the page that holds that one. */
  sessionPage(query: { size: number; page?: number; focus?: string }): Page<AutomationSessionView> {
    const total = Number(this.db.prepare('SELECT COUNT(*) AS n FROM automation_sessions').get()!.n)
    let page = Math.min(Math.max(1, query.page ?? 1), Math.max(1, Math.ceil(total / query.size)))
    const focused = query.focus && this.session(query.focus)
    if (focused) {
      const before = this.db
        .prepare('SELECT COUNT(*) AS n FROM automation_sessions WHERE seq>?')
        .get(focused.seq)!
      page = Math.floor(Number(before.n) / query.size) + 1
    }
    const takeovers = this.takeovers()
    const items = this.db
      .prepare('SELECT * FROM automation_sessions ORDER BY seq DESC LIMIT ? OFFSET ?')
      .all(query.size, (page - 1) * query.size)
      .map(sessionOf)
      .map(({ seq: _, ...session }) => ({
        ...session,
        grants: this.grants(session.id),
        takeovers: takeovers
          .filter((item) => item.sessionId === session.id)
          .map(({ sourceId, windowId, sessionId, name, takenAt }) => ({
            sourceId,
            windowId,
            sessionId,
            name,
            takenAt,
          })),
      }))
    return { items, total, page }
  }
}
export type AutomationSession = SessionRow
