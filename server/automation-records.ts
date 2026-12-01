// Automation records: sessions, their grants and takeovers, the windows a person keeps to
// themselves, and the activity log. Each change is one statement or one transaction; prompts are
// not records, and live with the service that waits for their answers.
import { randomUUID } from 'node:crypto'
import {
  AUTOMATION_ROW_CAP_MS,
  AUTOMATION_ROW_QUIET_MS,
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
  type AutomationWindow,
} from '../shared/automation.ts'
import type { AutomationSettings } from '../shared/settings.ts'
import type { Store } from './state.ts'

export const AUTOMATION_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS automation_sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, source_id TEXT NOT NULL, window_id TEXT, trust TEXT NOT NULL DEFAULT 'none' CHECK(trust IN ('none','read','readwrite')), created_at INTEGER NOT NULL, active_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS automation_grants (session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, source_id TEXT NOT NULL, window_id TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('read','take')), PRIMARY KEY(session_id,source_id,window_id,access))",
  // One session at most holds a window; the session's end releases it.
  'CREATE TABLE IF NOT EXISTS automation_takeovers (source_id TEXT NOT NULL, window_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, taken_at INTEGER NOT NULL, active_at INTEGER NOT NULL, PRIMARY KEY(source_id,window_id))',
  'CREATE TABLE IF NOT EXISTS automation_exclusive (source_id TEXT NOT NULL, window_id TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY(source_id,window_id))',
  // A row's body holds its counts or its event; names are those of when it was written.
  "CREATE TABLE IF NOT EXISTS automation_log (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('activity','event')), started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, body TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS automation_log_session ON automation_log(session_id, kind, ended_at)',
  'CREATE INDEX IF NOT EXISTS automation_log_ended ON automation_log(ended_at)',
  'CREATE TABLE IF NOT EXISTS automation_dropped (id INTEGER PRIMARY KEY CHECK(id = 0), count INTEGER NOT NULL)',
]

interface SessionRow {
  id: string
  name: string
  sourceId: string
  windowId?: string
  trust: AutomationTrust
  createdAt: number
  activeAt: number
}
const sessionOf = (row: Record<string, unknown>): SessionRow => ({
  id: String(row.id),
  name: String(row.name),
  sourceId: String(row.source_id),
  ...(row.window_id ? { windowId: String(row.window_id) } : {}),
  trust: row.trust as AutomationTrust,
  createdAt: Number(row.created_at),
  activeAt: Number(row.active_at),
})
const sameTarget = (a?: AutomationWindow, b?: AutomationWindow) =>
  a?.sourceId === b?.sourceId && a?.windowId === b?.windowId

/** A session's name: one line of readable text, never empty. */
export function sessionName(value: string | undefined, fallback: string) {
  const text = (value ?? '').replace(/[\x00-\x1f\x7f]/gu, ' ').trim()
  return (text || fallback).slice(0, 100)
}

export class AutomationRecords {
  /** Moves with every change, so the Automation page knows to fetch again. */
  revision = 0
  /** Requests waiting for a person; owned by the service, shown in the shared state. */
  prompts: AutomationPrompt[] = []

  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {}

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
      sessions: this.sessions().map(({ id, name, sourceId, windowId }) => ({
        id,
        name,
        sourceId,
        ...(windowId ? { windowId } : {}),
      })),
      takeovers: this.takeovers(),
      exclusive: this.db
        .prepare('SELECT source_id, window_id FROM automation_exclusive ORDER BY since')
        .all()
        .map((row) => ({ sourceId: String(row.source_id), windowId: String(row.window_id) })),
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
  /** The sessions a terminal started; a request from it names its own when it is the one. */
  sessionsFrom(sourceId: string, windowId: string | undefined): SessionRow[] {
    return this.sessions().filter(
      (session) => session.sourceId === sourceId && session.windowId === windowId,
    )
  }
  start(name: string, sourceId: string, windowId?: string): SessionRow {
    const now = this.now()
    const session: SessionRow = {
      id: randomUUID(),
      name,
      sourceId,
      ...(windowId ? { windowId } : {}),
      trust: 'none',
      createdAt: now,
      activeAt: now,
    }
    this.db
      .prepare(
        'INSERT INTO automation_sessions(id,name,source_id,window_id,trust,created_at,active_at) VALUES(?,?,?,?,?,?,?)',
      )
      .run(session.id, name, sourceId, windowId ?? null, 'none', now, now)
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
        this.log(session, this.target(takeover), { event: 'release', reason: 'ended' })
        released.push(takeover)
      }
      this.log(session, undefined, { event: 'end', reason })
      this.db.prepare('DELETE FROM automation_sessions WHERE id=?').run(session.id)
    }
    if (publish) this.changed()
    else this.touched()
    return { ended: ending, released }
  }

  // Grants.
  grants(sessionId: string): AutomationGrant[] {
    return this.db
      .prepare(
        'SELECT source_id, window_id, access FROM automation_grants WHERE session_id=? ORDER BY rowid',
      )
      .all(sessionId)
      .map((row) => ({
        sourceId: String(row.source_id),
        windowId: String(row.window_id),
        access: row.access as AutomationAccess,
      }))
  }
  /** A take grant also lets the session read the window. */
  granted(sessionId: string, window: AutomationWindow, access: AutomationAccess): boolean {
    return this.grants(sessionId).some(
      (grant) => sameTarget(grant, window) && (grant.access === access || grant.access === 'take'),
    )
  }
  grant(sessionId: string, window: AutomationWindow, access: AutomationAccess) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO automation_grants(session_id,source_id,window_id,access) VALUES(?,?,?,?)',
      )
      .run(sessionId, window.sourceId, window.windowId, access)
    this.changed()
  }
  revokeGrant(
    sessionId: string,
    window: AutomationWindow,
    access: AutomationAccess,
    target?: AutomationLogTarget,
  ): boolean {
    const removed = this.db
      .prepare(
        'DELETE FROM automation_grants WHERE session_id=? AND source_id=? AND window_id=? AND access=?',
      )
      .run(sessionId, window.sourceId, window.windowId, access).changes
    const session = this.session(sessionId)
    if (!removed || !session) return false
    this.log(session, target ?? this.target(window), { event: 'grant-revoked', access })
    this.changed()
    return true
  }

  // Takeovers.
  takeovers(): AutomationTakeover[] {
    return this.db
      .prepare(
        'SELECT t.source_id, t.window_id, t.session_id, t.taken_at, s.name FROM automation_takeovers t JOIN automation_sessions s ON s.id=t.session_id ORDER BY t.taken_at',
      )
      .all()
      .map((row) => ({
        sourceId: String(row.source_id),
        windowId: String(row.window_id),
        sessionId: String(row.session_id),
        name: String(row.name),
        takenAt: Number(row.taken_at),
      }))
  }
  takeover(window: AutomationWindow): AutomationTakeover | undefined {
    return this.takeovers().find((item) => sameTarget(item, window))
  }
  /** Takes the window for the session, unless another session or a person holds it. */
  take(
    session: SessionRow,
    window: AutomationWindow,
    target: AutomationLogTarget,
  ): 'taken' | 'exclusive' | AutomationTakeover {
    if (this.exclusive(window)) return 'exclusive'
    const held = this.takeover(window)
    if (held && held.sessionId !== session.id) return held
    if (!held) {
      const now = this.now()
      this.db
        .prepare(
          'INSERT INTO automation_takeovers(source_id,window_id,session_id,taken_at,active_at) VALUES(?,?,?,?,?)',
        )
        .run(window.sourceId, window.windowId, session.id, now, now)
      this.log(session, target, { event: 'take' })
      this.changed()
    }
    return 'taken'
  }
  /** Releases the window; with a session, only that session's takeover. */
  release(
    window: AutomationWindow,
    reason: AutomationReleaseReason,
    sessionId?: string,
    target?: AutomationLogTarget,
  ): boolean {
    const released = this.releaseRow(window, reason, sessionId, target)
    if (released) this.changed()
    return released
  }
  private releaseRow(
    window: AutomationWindow,
    reason: AutomationReleaseReason,
    sessionId?: string,
    target?: AutomationLogTarget,
  ): boolean {
    const held = this.takeover(window)
    if (!held || (sessionId && held.sessionId !== sessionId)) return false
    this.db
      .prepare('DELETE FROM automation_takeovers WHERE source_id=? AND window_id=?')
      .run(window.sourceId, window.windowId)
    const session = this.session(held.sessionId)
    if (session) this.log(session, target ?? this.target(window), { event: 'release', reason })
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
    const held = this.takeover(window)
    if (held) {
      this.release(window, 'revoked')
      this.db
        .prepare(
          "DELETE FROM automation_grants WHERE session_id=? AND source_id=? AND window_id=? AND access='take'",
        )
        .run(held.sessionId, window.sourceId, window.windowId)
    }
    this.db
      .prepare(
        'INSERT OR IGNORE INTO automation_exclusive(source_id,window_id,since) VALUES(?,?,?)',
      )
      .run(window.sourceId, window.windowId, this.now())
    this.changed()
    return held !== undefined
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
  /** A removed connection: every session from it ends, and nothing refers to its windows. */
  removeSource(sourceId: string) {
    this.end((session) => session.sourceId === sourceId, 'connection', false)
    for (const table of ['automation_takeovers', 'automation_grants', 'automation_exclusive'])
      this.db.prepare(`DELETE FROM ${table} WHERE source_id=?`).run(sourceId)
    this.touched()
  }

  // The log.
  private settings(): AutomationSettings {
    return this.store.settings().automation
  }
  /** A window named as the log keeps it: by its current names, else by its ids. */
  target(window: AutomationWindow, names?: { connection?: string; window?: string }) {
    const source = this.store.get<{ name: string }>('source', window.sourceId)
    return {
      ...window,
      connection: names?.connection ?? source?.name ?? window.sourceId,
      window: names?.window ?? window.windowId,
    }
  }
  /** The newest row of this kind for the session, if events may still join it now. */
  private openRow(sessionId: string, kind: 'activity' | 'event', now: number) {
    const row = this.db
      .prepare(
        'SELECT id, started_at, ended_at, body FROM automation_log WHERE session_id=? AND kind=? ORDER BY ended_at DESC, id DESC LIMIT 1',
      )
      .get(sessionId, kind)
    if (
      !row ||
      now - Number(row.ended_at) > AUTOMATION_ROW_QUIET_MS ||
      now - Number(row.started_at) >= AUTOMATION_ROW_CAP_MS
    )
      return
    return { id: Number(row.id), body: JSON.parse(String(row.body)) }
  }
  private insertRow(session: SessionRow, kind: 'activity' | 'event', now: number, body: object) {
    this.db
      .prepare(
        'INSERT INTO automation_log(session_id,name,kind,started_at,ended_at,body) VALUES(?,?,?,?,?,?)',
      )
      .run(session.id, session.name, kind, now, now, JSON.stringify(body))
    this.prune()
  }
  /** An authorization event; the same one again on the same terminal adds to its row's count. */
  log(session: SessionRow, target: AutomationLogTarget | undefined, event: AutomationEvent) {
    const now = this.now()
    const open = this.openRow(session.id, 'event', now)
    const body = { ...event, ...(target ? { target } : {}) }
    if (open) {
      const { count, ...previous } = open.body as { count: number }
      if (
        JSON.stringify({ ...previous, target: undefined }) ===
          JSON.stringify({ ...body, target: undefined }) &&
        sameTarget((previous as { target?: AutomationWindow }).target, target)
      ) {
        this.db
          .prepare('UPDATE automation_log SET ended_at=?, body=? WHERE id=?')
          .run(now, JSON.stringify({ ...body, count: count + 1 }), open.id)
        return
      }
    }
    this.insertRow(session, 'event', now, { ...body, count: 1 })
  }
  /** A read or a write on a terminal: counted in the session's current row, never its content. */
  count(session: SessionRow, target: AutomationLogTarget, kind: 'reads' | 'writes') {
    const now = this.now()
    const open = this.openRow(session.id, 'activity', now)
    const terminals: AutomationActivityRow['terminals'] = open?.body.terminals ?? []
    let entry = terminals.find((item) => sameTarget(item, target))
    if (!entry) terminals.push((entry = { ...target, reads: 0, writes: 0 }))
    else Object.assign(entry, { connection: target.connection, window: target.window })
    entry[kind]++
    if (open)
      this.db
        .prepare('UPDATE automation_log SET ended_at=?, body=? WHERE id=?')
        .run(now, JSON.stringify({ terminals }), open.id)
    else this.insertRow(session, 'activity', now, { terminals })
    this.revision++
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
      .prepare('SELECT * FROM automation_log ORDER BY ended_at DESC, id DESC')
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
            ...JSON.parse(String(row.body)),
          }) as AutomationLogRow,
      )
  }
  view(): { sessions: AutomationSessionView[]; log: AutomationLogRow[]; dropped: number } {
    return {
      sessions: this.sessions().map((session) => ({ ...session, grants: this.grants(session.id) })),
      log: this.logRows(),
      dropped: this.dropped(),
    }
  }
}
export type AutomationSession = SessionRow
