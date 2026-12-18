// Automation records: sessions, their grants and takeovers, the windows a person keeps to
// themselves, and the activity log. Each change is one statement or one transaction; prompts are
// not records, and live with the service that waits for their answers.
import { randomBytes } from 'node:crypto'
import {
  AUTOMATION_ACTIVE_MS,
  AUTOMATION_ROW_CAP_MS,
  AUTOMATION_ROW_QUIET_MS,
  readableName,
  type AutomationAccess,
  type AutomationActivityRow,
  type AutomationDot,
  type AutomationEndReason,
  type AutomationEvent,
  type AutomationGrant,
  type AutomationLogRow,
  type AutomationLogTarget,
  type AutomationPrompt,
  type AutomationReleaseReason,
  type AutomationSessionView,
  type AutomationSummary,
  type AutomationTerminalView,
  type AutomationTakeover,
  type AutomationPreset,
  type AutomationWindow,
} from '../shared/automation.ts'
import { newId, isId } from '../shared/ids.ts'
import type { Page } from '../shared/paging.ts'
import type { AutomationSettings } from '../shared/settings.ts'
import { continueSequence, nextSequence } from './sequence.ts'
import type { Decision, Edit, Permission, Rule } from '../shared/operations.ts'
import type { Store, Canvas } from './state.ts'

// Sessions, grants and takeovers each keep the server's sequence (`seq`) when they were made: a
// listing that began before that cannot speak of them. Their times are for people and for idling.
export const AUTOMATION_SCHEMA = [
  // A session started from a pane (its runtime's address), else from outside any pane ('').
  "CREATE TABLE IF NOT EXISTS automation_sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connection_id TEXT NOT NULL, runtime_id TEXT, window_id TEXT, pane TEXT NOT NULL, preset TEXT NOT NULL DEFAULT 'assist' CHECK(preset IN ('view','assist','auto','unsafe')), created_at INTEGER NOT NULL, active_at INTEGER NOT NULL, seq INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS automation_rules (session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, operation TEXT NOT NULL, target TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('allow','ask','deny')), PRIMARY KEY(session_id,operation,target))",
  // Grants and takeovers keep the names their window had, which the log says when they end.
  "CREATE TABLE IF NOT EXISTS automation_grants (session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, connection_id TEXT NOT NULL, runtime_id TEXT NOT NULL, window_id TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('read','take')), connection TEXT NOT NULL, window TEXT NOT NULL, granted_at INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(session_id,connection_id,runtime_id,window_id,access))",
  // One session at most holds a window; the session's end releases it.
  // A one-time takeover stays active until released or explicitly denied, including by View.
  'CREATE TABLE IF NOT EXISTS automation_takeovers (connection_id TEXT NOT NULL, runtime_id TEXT NOT NULL, window_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, taken_at INTEGER NOT NULL, active_at INTEGER NOT NULL, connection TEXT NOT NULL, window TEXT NOT NULL, seq INTEGER NOT NULL, once INTEGER NOT NULL, PRIMARY KEY(connection_id,runtime_id,window_id))',
  'CREATE TABLE IF NOT EXISTS automation_exclusive (connection_id TEXT NOT NULL, runtime_id TEXT NOT NULL, window_id TEXT NOT NULL, since INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(connection_id,runtime_id,window_id))',
  // The boot of each connection's terminal server, where its runtime names one, as the newest
  // listing (by the sequence its read began at) said: records of another boot are of other windows.
  'CREATE TABLE IF NOT EXISTS automation_boots (connection_id TEXT NOT NULL, runtime_id TEXT NOT NULL, boot TEXT NOT NULL, read INTEGER NOT NULL, PRIMARY KEY(connection_id,runtime_id))',
  // The id Canvas gives a window, once, for as long as the window lives: a runtime's own id is
  // reused by another window after a reboot, so it is no handle to write down. A retired id stays
  // here, and resolves to nothing.
  'CREATE TABLE IF NOT EXISTS automation_terminals (id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, runtime_id TEXT NOT NULL, window_id TEXT NOT NULL, boot TEXT NOT NULL, issued_at INTEGER NOT NULL, retired_at INTEGER)',
  'CREATE UNIQUE INDEX IF NOT EXISTS automation_terminals_window ON automation_terminals(connection_id,runtime_id,window_id) WHERE retired_at IS NULL',
  // A session's timeline: a row's body holds its counts or its event, with the names its terminal
  // had when it was written.
  "CREATE TABLE IF NOT EXISTS automation_log (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('activity','event')), started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, body TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS automation_log_session ON automation_log(session_id, kind, ended_at)',
  'CREATE INDEX IF NOT EXISTS automation_log_ended ON automation_log(ended_at)',
  // Sessions that ended, and why, kept while their timeline keeps any row: the page shows them,
  // and a CLI still using one is told why it ended.
  'CREATE TABLE IF NOT EXISTS automation_ended_sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connection_id TEXT NOT NULL, runtime_id TEXT, window_id TEXT, preset TEXT NOT NULL, created_at INTEGER NOT NULL, active_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, reason TEXT NOT NULL)',
]

interface SessionRow {
  id: string
  name: string
  connectionId: string
  runtimeId?: string
  windowId?: string
  pane: string
  preset: AutomationPreset
  createdAt: number
  activeAt: number
  /** The server's sequence when it started. */
  seq: number
}
const sessionOf = (row: Record<string, unknown>): SessionRow => ({
  id: String(row.id),
  name: String(row.name),
  connectionId: String(row.connection_id),
  ...(row.runtime_id ? { runtimeId: String(row.runtime_id) } : {}),
  ...(row.window_id ? { windowId: String(row.window_id) } : {}),
  pane: String(row.pane),
  preset: row.preset as AutomationPreset,
  createdAt: Number(row.created_at),
  activeAt: Number(row.active_at),
  seq: Number(row.seq),
})
export const automationWindowKey = (window: AutomationWindow) =>
  JSON.stringify([window.runtimeId, window.windowId])
const windowKey = automationWindowKey
const sameTarget = (a?: AutomationWindow, b?: AutomationWindow) =>
  a?.runtimeId === b?.runtimeId && a?.windowId === b?.windowId
const sameRuntime = (
  a: Pick<AutomationWindow, 'runtimeId'>,
  b: Pick<AutomationWindow, 'runtimeId'>,
) => a.runtimeId === b.runtimeId

/**
 * A session's name: one line of readable text, never empty. Controls, format characters (which
 * reorder text) and line breaks become spaces, so a name cannot pass for another in a prompt.
 */
export function sessionName(value: string | undefined, fallback: string) {
  return (readableName(value ?? '') || readableName(fallback)).slice(0, 100)
}
/** A session that ended, as the page shows it. */
interface EndedRow extends Omit<SessionRow, 'pane' | 'seq'> {
  endedAt: number
  reason: AutomationEndReason
}
const endedOf = (row: Record<string, unknown>): EndedRow => ({
  id: String(row.id),
  name: String(row.name),
  connectionId: String(row.connection_id),
  ...(row.runtime_id ? { runtimeId: String(row.runtime_id) } : {}),
  ...(row.window_id ? { windowId: String(row.window_id) } : {}),
  preset: row.preset as AutomationPreset,
  createdAt: Number(row.created_at),
  activeAt: Number(row.active_at),
  endedAt: Number(row.ended_at),
  reason: row.reason as AutomationEndReason,
})
/** How many of its newest time windows a session's card shows. */
const CARD_DOTS = 3
/** The span a session's recent reads and writes are counted over. */
const RECENT_MS = 3_600_000
/** A takeover with the names its window had when it was taken, and the sequence it was taken at. */
type StoredTarget = AutomationLogTarget & { connectionId: string }
type HeldWindow = AutomationTakeover & StoredTarget & { seq: number; once: boolean }
const logTargetOf = (row: Record<string, unknown>): AutomationLogTarget => ({
  runtimeId: String(row.runtime_id),
  windowId: String(row.window_id),
  connection: String(row.connection),
  window: String(row.window),
})
const targetOf = (row: Record<string, unknown>): StoredTarget => ({
  ...logTargetOf(row),
  connectionId: String(row.connection_id),
})

export class AutomationRecords {
  /** Moves with every change, so the Automation page knows to fetch again. */
  revision = 0
  /** Requests waiting for a person; owned by the service, shown in the shared state. */
  prompts: AutomationPrompt[] = []
  edits: Edit[] = []

  /**
   * Whether a session has a request in flight or a question waiting for a person, which only the
   * service knows: it says so here, and publishes when that changes.
   */
  busy: (sessionId: string) => boolean = () => false

  private publishing?: ReturnType<typeof setTimeout>
  /** A publish when a session's last request is a minute old, and it may be idle by then. */
  private settling?: { at: number; timer: ReturnType<typeof setTimeout> }
  /** Why takeovers ended since the service last asked, by `connectionId/windowId`. */
  private released = new Map<string, AutomationReleaseReason>()

  private readonly store
  private readonly now

  constructor(store: Store, now: () => number = Date.now) {
    this.store = store
    this.now = now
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
  private connectionId(runtimeId: string) {
    return this.store.requireRuntime(runtimeId).connection.id
  }
  private storedTarget(target: AutomationLogTarget): StoredTarget {
    return { ...target, connectionId: this.connectionId(target.runtimeId) }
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
      sessions: this.states(),
      prompts: this.prompts,
      ...(this.edits.length && { edits: this.edits }),
    }
  }
  /**
   * The sessions that run, newest first, and whether each is at work: it holds a terminal, is
   * busy, or made a request within the last minute. A session at work only by that minute is
   * looked at again when it passes, so that every browser hears it went idle.
   */
  states(): AutomationSummary['sessions'] {
    const now = this.now()
    const holding = new Set(this.takeovers().map((item) => item.sessionId))
    for (const edit of this.edits) if (edit.active) holding.add(edit.sessionId)
    let next: number | undefined
    const states = this.db
      .prepare('SELECT id, name, active_at FROM automation_sessions ORDER BY seq DESC')
      .all()
      .map((row) => {
        const id = String(row.id),
          until = Number(row.active_at) + AUTOMATION_ACTIVE_MS
        const recent = until > now
        if (recent) next = Math.min(next ?? until, until)
        const active = holding.has(id) || this.busy(id) || recent
        return {
          id,
          name: String(row.name),
          state: active ? ('active' as const) : ('idle' as const),
        }
      })
    if (next !== undefined && (!this.settling || this.settling.at > next)) {
      if (this.settling) clearTimeout(this.settling.timer)
      const timer = setTimeout(
        () => {
          this.settling = undefined
          this.store.publish()
        },
        next - now + 1,
      )
      timer.unref()
      this.settling = { at: next, timer }
    }
    return states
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
  /** The sessions a connection runs. */
  sessionsOf(connectionId: string): SessionRow[] {
    return this.sessions().filter((session) => session.connectionId === connectionId)
  }
  /** Why a session ended, while the page still keeps it. */
  endedBecause(sessionId: string): AutomationEndReason | undefined {
    const row = this.db
      .prepare('SELECT reason FROM automation_ended_sessions WHERE id=?')
      .get(sessionId)
    return row ? (row.reason as AutomationEndReason) : undefined
  }
  /** A new id, of no session that runs or that the page keeps. */
  private newId(): string {
    for (;;) {
      const id = newId('session', randomBytes(12))
      const used = this.db
        .prepare(
          'SELECT 1 FROM automation_sessions WHERE id=? UNION ALL SELECT 1 FROM automation_ended_sessions WHERE id=?',
        )
        .get(id, id)
      if (!used) return id
    }
  }
  /**
   * A new session, from a pane (its runtime's address) or from outside any pane (''). Its id is
   * what every later command names; a pane may run several, each its own.
   */
  start(
    name: string,
    connectionId: string,
    runtimeId: string | undefined,
    windowId: string | undefined,
    pane: string,
  ): SessionRow {
    const now = this.now()
    const session: SessionRow = {
      id: this.newId(),
      name,
      connectionId,
      ...(runtimeId ? { runtimeId } : {}),
      ...(windowId ? { windowId } : {}),
      pane,
      preset: 'assist',
      createdAt: now,
      activeAt: now,
      seq: nextSequence(),
    }
    this.db
      .prepare(
        'INSERT INTO automation_sessions(id,name,connection_id,runtime_id,window_id,pane,created_at,active_at,seq) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        session.id,
        name,
        connectionId,
        runtimeId ?? null,
        windowId ?? null,
        pane,
        now,
        now,
        session.seq,
      )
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
          'UPDATE automation_takeovers SET active_at=? WHERE connection_id=? AND runtime_id=? AND window_id=? AND session_id=?',
        )
        .run(
          now,
          this.connectionId(window.runtimeId),
          window.runtimeId,
          window.windowId,
          session.id,
        )
  }
  rules(id: string): Rule[] {
    return this.db
      .prepare('SELECT operation, target, decision FROM automation_rules WHERE session_id=?')
      .all(id)
      .map((row) => ({
        operation: row.operation as Permission,
        decision: row.decision as Decision,
        ...(row.target ? { target: String(row.target) } : {}),
      }))
  }
  rule(id: string, operation: Permission, target: string): Decision | undefined {
    const match = this.db
      .prepare(
        "SELECT decision FROM automation_rules WHERE session_id=? AND operation=? AND target IN ('',?) ORDER BY target DESC LIMIT 1",
      )
      .get(id, operation, target)
    return match?.decision as Decision | undefined
  }
  /** An explicit block on this window also covers operations outside its input channel. */
  terminalBlocked(session: string, terminal: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM automation_rules WHERE session_id=? AND target=? AND operation='terminals.read' AND decision='deny'",
      )
      .get(session, terminal)
  }
  resourceName(id: string) {
    if (isId('canvas', id)) return this.store.get<Canvas>('canvas', id)?.name ?? ''
    if (isId('asset', id)) return this.store.assets.get(id)?.name ?? ''
    if (isId('runtime', id)) return this.store.resolveRuntime(id)?.runtime.name ?? ''
    return this.store.note(id)?.title ?? ''
  }
  setRule(id: string, operation: Permission, target: string, decision: Decision | null) {
    return this.setRules(id, target, [{ operation, decision }])
  }
  setRules(
    id: string,
    target: string,
    rules: Array<{ operation: Permission; decision: Decision | null }>,
    terminal?: AutomationLogTarget,
  ) {
    const session = this.session(id)
    if (!session) return false
    for (const { operation, decision } of rules) {
      if (!decision)
        this.db
          .prepare('DELETE FROM automation_rules WHERE session_id=? AND operation=? AND target=?')
          .run(id, operation, target)
      else
        this.db
          .prepare(
            'INSERT OR REPLACE INTO automation_rules(session_id,operation,target,decision) VALUES(?,?,?,?)',
          )
          .run(id, operation, target, decision)
    }
    // One timeline entry for the selected level, even when it changes a group of rights.
    const { operation, decision } =
      rules.find(
        ({ operation, decision }) =>
          decision === 'allow' &&
          ['canvases.take', 'notes.take', 'assets.push'].includes(operation),
      ) ??
      rules.find(({ operation, decision }) => decision === 'allow' && operation === 'notes.edit') ??
      rules[0]!
    this.log(session, terminal, {
      event: 'operation',
      operation,
      resource: target ? readableName(terminal?.window ?? this.resourceName(target)) : '*',
      resourceId: target || undefined,
      result: decision ?? 'reset',
    })
    this.changed()
    return true
  }
  setPreset(id: string, preset: AutomationPreset, log = true): boolean {
    const session = this.session(id)
    if (!session || session.preset === preset) return !!session
    this.db.prepare('UPDATE automation_sessions SET preset=? WHERE id=?').run(preset, id)
    if (log) this.log(session, undefined, { event: 'preset', preset })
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
      // Its grants and takeovers go with its row; the page keeps what it was.
      this.db
        .prepare(
          'INSERT INTO automation_ended_sessions(id,name,connection_id,runtime_id,window_id,preset,created_at,active_at,ended_at,reason) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          session.id,
          session.name,
          session.connectionId,
          session.runtimeId ?? null,
          session.windowId ?? null,
          session.preset,
          session.createdAt,
          session.activeAt,
          this.now(),
          reason,
        )
      this.db.prepare('DELETE FROM automation_sessions WHERE id=?').run(session.id)
    }
    if (publish) this.changed()
    else this.touched()
    return { ended: ending, released }
  }

  /**
   * Forgets a session the page keeps as history, with everything it did. A session that runs is
   * not history — ending it is what the page offers — and an id it does not keep finds nothing.
   */
  forget(id: string): boolean {
    const kept = this.db.prepare('SELECT 1 FROM automation_ended_sessions WHERE id=?').get(id)
    if (!kept) return false
    this.db.prepare('DELETE FROM automation_log WHERE session_id=?').run(id)
    this.db.prepare('DELETE FROM automation_ended_sessions WHERE id=?').run(id)
    this.changed()
    return true
  }
  /** Forgets every session the page keeps as history, with their timelines; says how many. */
  forgetHistory(): number {
    const kept = Number(
      this.db.prepare('SELECT COUNT(*) AS n FROM automation_ended_sessions').get()!.n,
    )
    if (!kept) return 0
    this.db
      .prepare(
        'DELETE FROM automation_log WHERE session_id IN (SELECT id FROM automation_ended_sessions)',
      )
      .run()
    this.db.prepare('DELETE FROM automation_ended_sessions').run()
    this.changed()
    return kept
  }
  // Grants.
  grants(sessionId: string): Array<AutomationGrant & AutomationLogTarget> {
    return this.db
      .prepare('SELECT * FROM automation_grants WHERE session_id=? ORDER BY rowid')
      .all(sessionId)
      .map((row) => ({ ...logTargetOf(row), access: row.access as AutomationAccess }))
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
        'INSERT OR IGNORE INTO automation_grants(session_id,connection_id,runtime_id,window_id,access,connection,window,granted_at,seq) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        sessionId,
        this.connectionId(target.runtimeId),
        target.runtimeId,
        target.windowId,
        access,
        target.connection,
        target.window,
        this.now(),
        nextSequence(),
      )
    const session = this.session(sessionId)
    if (session) this.log(session, target, { event: 'grant', access })
    this.changed()
  }
  /**
   * What a session may do on one window, as a person sets it: nothing, reading it, or taking it
   * over (which reads too). The window keeps one grant, so a level change replaces the other.
   */
  setGrant(sessionId: string, target: AutomationLogTarget, access: AutomationAccess | null) {
    if (!this.session(sessionId)) return false
    const have = this.grants(sessionId).filter((item) => sameTarget(item, target))
    for (const grant of have)
      if (grant.access !== access) this.revokeGrant(sessionId, target, grant.access)
    if (access && !have.some((item) => item.access === access))
      this.grant(sessionId, target, access)
    return true
  }
  revokeGrant(sessionId: string, window: AutomationWindow, access: AutomationAccess): boolean {
    const session = this.session(sessionId)
    const grant = this.grants(sessionId).find(
      (item) => sameTarget(item, window) && item.access === access,
    )
    if (!session || !grant) return false
    this.db
      .prepare(
        'DELETE FROM automation_grants WHERE session_id=? AND connection_id=? AND runtime_id=? AND window_id=? AND access=?',
      )
      .run(
        sessionId,
        this.connectionId(window.runtimeId),
        window.runtimeId,
        window.windowId,
        access,
      )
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
          'INSERT INTO automation_takeovers(connection_id,runtime_id,window_id,session_id,taken_at,active_at,connection,window,seq,once) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          this.connectionId(target.runtimeId),
          target.runtimeId,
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
   * Canvas lost what it knew of a runtime's terminals, which may now be others with the same ids:
   * its sessions end, and every right on its windows goes, whichever session held it. A person's
   * marks stay: at worst they keep automation from a window that reuses an id.
   */
  loseRuntime(runtimeId: string): boolean {
    this.db
      .prepare(
        'UPDATE automation_terminals SET retired_at=? WHERE runtime_id=? AND retired_at IS NULL',
      )
      .run(this.now(), runtimeId)
    let changed = !!this.end((session) => session.runtimeId === runtimeId, 'lost', false).ended
      .length
    for (const takeover of this.takeovers())
      if (takeover.runtimeId === runtimeId) changed = this.releaseRow(takeover, 'lost') || changed
    changed =
      this.db.prepare('DELETE FROM automation_grants WHERE runtime_id=?').run(runtimeId).changes >
        0 || changed
    if (changed) this.changed()
    return changed
  }
  /** The connections any session, grant or takeover refers to. */
  referenced(): Set<string> {
    return new Set(
      this.db
        .prepare(
          'SELECT connection_id FROM automation_sessions UNION SELECT connection_id FROM automation_grants UNION SELECT connection_id FROM automation_takeovers',
        )
        .all()
        .map((row) => String(row.connection_id)),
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
      .prepare(
        'DELETE FROM automation_takeovers WHERE connection_id=? AND runtime_id=? AND window_id=?',
      )
      .run(this.connectionId(window.runtimeId), window.runtimeId, window.windowId)
    this.released.set(windowKey(window), reason)
    const session = this.session(held.sessionId)
    if (session) this.log(session, held, { event: 'release', reason })
    return true
  }
  /** Takeovers whose session has not used the window for this long, oldest first. */
  idleTakeovers(idleMs: number): AutomationWindow[] {
    return this.db
      .prepare(
        'SELECT connection_id, runtime_id, window_id FROM automation_takeovers WHERE active_at<=?',
      )
      .all(this.now() - idleMs)
      .map((row) => ({
        runtimeId: String(row.runtime_id),
        windowId: String(row.window_id),
      }))
  }

  // Windows a person keeps to themselves.
  /** The windows people keep to themselves. */
  exclusiveWindows(): AutomationWindow[] {
    return this.db
      .prepare(
        'SELECT connection_id, runtime_id, window_id FROM automation_exclusive ORDER BY since',
      )
      .all()
      .map((row) => ({
        runtimeId: String(row.runtime_id),
        windowId: String(row.window_id),
      }))
  }
  exclusive(window: AutomationWindow): boolean {
    return !!this.db
      .prepare(
        'SELECT 1 FROM automation_exclusive WHERE connection_id=? AND runtime_id=? AND window_id=?',
      )
      .get(this.connectionId(window.runtimeId), window.runtimeId, window.windowId)
  }
  /**
   * A person keeps the window: any takeover ends at once, and with it the taking session's
   * permission to take it again. Ending only clears the mark.
   */
  setExclusive(window: AutomationWindow, on: boolean): boolean {
    if (!on) {
      const removed = this.db
        .prepare(
          'DELETE FROM automation_exclusive WHERE connection_id=? AND runtime_id=? AND window_id=?',
        )
        .run(this.connectionId(window.runtimeId), window.runtimeId, window.windowId).changes
      if (removed) this.changed()
      return removed > 0
    }
    // One change: no one is ever told the window is let go and not kept.
    const held = this.takeover(window)
    if (held) {
      this.releaseRow(window, 'revoked')
      this.db
        .prepare(
          "DELETE FROM automation_grants WHERE session_id=? AND connection_id=? AND runtime_id=? AND window_id=? AND access='take'",
        )
        .run(held.sessionId, this.connectionId(window.runtimeId), window.runtimeId, window.windowId)
    }
    this.db
      .prepare(
        'INSERT OR IGNORE INTO automation_exclusive(connection_id,runtime_id,window_id,since,seq) VALUES(?,?,?,?,?)',
      )
      .run(
        this.connectionId(window.runtimeId),
        window.runtimeId,
        window.windowId,
        this.now(),
        nextSequence(),
      )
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
    target: Pick<AutomationWindow, 'runtimeId'>,
    listed: { windows: ReadonlySet<string>; panes: ReadonlySet<string>; boot?: string },
    read: number,
  ): boolean {
    // A new boot's windows are others, whatever ids it gives again: nothing made under the old
    // one applies, not even a person's mark, which was on a window that is gone.
    const { runtimeId } = target
    const connectionId = this.connectionId(runtimeId)
    const rebooted = this.rebooted(target, listed.boot, read)
    // A new boot's windows are others, and so are the ones a listing no longer names: their ids
    // retire, and the windows that remain keep theirs.
    if (rebooted) this.retireTerminals(target)
    else {
      const stale = new Set(
        this.db
          .prepare(
            'SELECT window_id FROM automation_terminals WHERE connection_id=? AND runtime_id=? AND retired_at IS NULL',
          )
          .all(connectionId, runtimeId)
          .map((row) => String(row.window_id))
          .filter((windowId) => !listed.windows.has(windowId)),
      )
      if (stale.size) this.retireTerminals(target, stale)
    }
    const gone = (windowId: string | undefined) =>
      !!windowId && (rebooted || !listed.windows.has(windowId))
    const closed = (session: SessionRow) =>
      gone(session.windowId) || (!!session.pane && (rebooted || !listed.panes.has(session.pane)))
    let changed = !!this.end(
      (session) =>
        session.connectionId === connectionId &&
        session.runtimeId === runtimeId &&
        closed(session) &&
        session.seq <= read,
      'terminal',
      false,
    ).ended.length
    for (const takeover of this.takeovers())
      if (sameRuntime(takeover, target) && gone(takeover.windowId) && takeover.seq <= read)
        changed = this.releaseRow(takeover, 'closed') || changed
    for (const row of this.db
      .prepare(
        'SELECT DISTINCT window_id FROM automation_grants WHERE connection_id=? AND runtime_id=? AND seq<=?',
      )
      .all(connectionId, runtimeId, read))
      if (gone(String(row.window_id)))
        changed =
          this.db
            .prepare(
              'DELETE FROM automation_grants WHERE connection_id=? AND runtime_id=? AND window_id=? AND seq<=?',
            )
            .run(connectionId, runtimeId, String(row.window_id), read).changes > 0 || changed
    if (rebooted)
      changed =
        this.db
          .prepare(
            'DELETE FROM automation_exclusive WHERE connection_id=? AND runtime_id=? AND seq<=?',
          )
          .run(connectionId, runtimeId, read).changes > 0 || changed
    if (changed) this.changed()
    return changed
  }
  /**
   * The id of a window of this connection, issued the first time it is seen and kept until the
   * window closes or the connection reboots: what every command names it by. A retired id never
   * names another window.
   */
  terminalId(runtimeId: string, windowId: string, boot: string | undefined): string {
    const connectionId = this.connectionId(runtimeId)
    const live = this.db
      .prepare(
        'SELECT id FROM automation_terminals WHERE connection_id=? AND runtime_id=? AND window_id=? AND retired_at IS NULL',
      )
      .get(connectionId, runtimeId, windowId)
    if (live) return String(live.id)
    let id: string
    do id = newId('terminal', randomBytes(12))
    while (this.db.prepare('SELECT 1 FROM automation_terminals WHERE id=?').get(id))
    this.db
      .prepare(
        'INSERT INTO automation_terminals(id,connection_id,runtime_id,window_id,boot,issued_at) VALUES(?,?,?,?,?,?)',
      )
      .run(id, connectionId, runtimeId, windowId, boot ?? '', this.now())
    return id
  }
  /** The window an id names now; a retired id names none. */
  terminal(id: string): AutomationWindow | undefined {
    const row = this.db
      .prepare(
        'SELECT connection_id, runtime_id, window_id FROM automation_terminals WHERE id=? AND retired_at IS NULL',
      )
      .get(id)
    return row
      ? {
          runtimeId: String(row.runtime_id),
          windowId: String(row.window_id),
        }
      : undefined
  }
  /** Retires the ids of these windows, and of every window of a connection that rebooted. */
  private retireTerminals(
    target: Pick<AutomationWindow, 'runtimeId'>,
    windowIds?: ReadonlySet<string>,
  ) {
    const now = this.now()
    if (!windowIds)
      this.db
        .prepare(
          'UPDATE automation_terminals SET retired_at=? WHERE connection_id=? AND runtime_id=? AND retired_at IS NULL',
        )
        .run(now, this.connectionId(target.runtimeId), target.runtimeId)
    else
      for (const windowId of windowIds)
        this.db
          .prepare(
            'UPDATE automation_terminals SET retired_at=? WHERE connection_id=? AND runtime_id=? AND window_id=? AND retired_at IS NULL',
          )
          .run(now, this.connectionId(target.runtimeId), target.runtimeId, windowId)
  }

  /** Notes the boot a listing read at `read` names; true when it follows another. */
  private rebooted(
    target: Pick<AutomationWindow, 'runtimeId'>,
    boot: string | undefined,
    read: number,
  ): boolean {
    if (!boot) return false
    const known = this.db
      .prepare('SELECT boot, read FROM automation_boots WHERE connection_id=? AND runtime_id=?')
      .get(this.connectionId(target.runtimeId), target.runtimeId)
    // A listing read before the one that named the boot known says nothing newer of it.
    if (known && (known.boot === boot || Number(known.read) > read)) return false
    this.db
      .prepare(
        'INSERT INTO automation_boots(connection_id,runtime_id,boot,read) VALUES(?,?,?,?) ON CONFLICT(connection_id,runtime_id) DO UPDATE SET boot=excluded.boot, read=excluded.read',
      )
      .run(this.connectionId(target.runtimeId), target.runtimeId, boot, read)
    return !!known
  }
  /** The windows closed through Canvas: their sessions end, and nothing of them stays. */
  removeWindows(runtimeId: string, windowIds: readonly string[]): boolean {
    const connectionId = this.connectionId(runtimeId)
    const closed = new Set(windowIds)
    let changed = !!this.end(
      (session) =>
        session.connectionId === connectionId &&
        session.runtimeId === runtimeId &&
        closed.has(session.windowId ?? ''),
      'terminal',
      false,
    ).ended.length
    for (const windowId of closed) {
      changed = this.releaseRow({ runtimeId, windowId }, 'closed') || changed
      for (const table of ['automation_grants', 'automation_exclusive'])
        changed =
          this.db
            .prepare(`DELETE FROM ${table} WHERE connection_id=? AND runtime_id=? AND window_id=?`)
            .run(connectionId, runtimeId, windowId).changes > 0 || changed
    }
    this.retireTerminals({ runtimeId }, closed)
    if (changed) this.touched()
    return changed
  }
  /** A removed or repointed runtime loses its sessions and all rights to its old windows. */
  removeRuntime(runtimeId: string, reason: 'runtime' | 'runtime-changed' = 'runtime') {
    const ended = this.end((session) => session.runtimeId === runtimeId, reason, false)
    for (const takeover of this.takeovers())
      if (takeover.runtimeId === runtimeId) this.releaseRow(takeover, 'closed')
    for (const table of [
      'automation_grants',
      'automation_takeovers',
      'automation_exclusive',
      'automation_boots',
      'automation_terminals',
    ])
      this.db.prepare(`DELETE FROM ${table} WHERE runtime_id=?`).run(runtimeId)
    if (ended.ended.length) this.changed()
  }
  /**
   * A connection removed, or pointed elsewhere: every session from it ends, and nothing refers to
   * its windows, whose ids may name others there.
   */
  removeConnection(connectionId: string, reason: 'connection' | 'changed' = 'connection') {
    this.end((session) => session.connectionId === connectionId, reason, false)
    for (const takeover of this.takeovers())
      if (takeover.connectionId === connectionId) this.releaseRow(takeover, 'closed')
    for (const table of [
      'automation_grants',
      'automation_exclusive',
      'automation_boots',
      'automation_terminals',
    ])
      this.db.prepare(`DELETE FROM ${table} WHERE connection_id=?`).run(connectionId)
    this.touched()
  }

  // The log.
  private settings(): AutomationSettings {
    return this.store.settings().automation
  }
  /** The session's rows of this kind that what it does now may still join, newest first. */
  private openRows(session: SessionRow, kind: 'activity' | 'event', now: number) {
    return this.db
      .prepare(
        'SELECT id, body FROM automation_log WHERE session_id=? AND kind=? AND ended_at>=? AND started_at>? ORDER BY ended_at DESC, id DESC',
      )
      .all(session.id, kind, now - AUTOMATION_ROW_QUIET_MS, now - AUTOMATION_ROW_CAP_MS)
      .map((row) => ({ id: Number(row.id), body: JSON.parse(String(row.body)) }))
  }
  private insertRow(session: SessionRow, kind: 'activity' | 'event', now: number, body: object) {
    this.db
      .prepare(
        'INSERT INTO automation_log(session_id,kind,started_at,ended_at,body) VALUES(?,?,?,?,?)',
      )
      .run(session.id, kind, now, now, JSON.stringify(body))
    this.prune()
  }
  private updateRow(id: number, now: number, body: object) {
    this.db
      .prepare('UPDATE automation_log SET ended_at=?, body=? WHERE id=?')
      .run(now, JSON.stringify(body), id)
  }
  /**
   * An authorization event. The same one from the same session on the same terminal within a
   * row's time window adds to that row's count, whatever came between.
   */
  log(session: SessionRow, target: AutomationLogTarget | undefined, event: AutomationEvent) {
    const now = this.now()
    const key = (value: object) => JSON.stringify({ ...value, target: undefined, count: undefined })
    const storedTarget = target ? this.storedTarget(target) : undefined
    const body = {
      ...event,
      ...(storedTarget
        ? {
            target: {
              runtimeId: storedTarget.runtimeId,
              windowId: storedTarget.windowId,
              connection: storedTarget.connection,
              window: storedTarget.window,
            },
          }
        : {}),
    }
    const same = this.openRows(session, 'event', now).find(
      (row) => key(row.body) === key(body) && sameTarget(row.body.target, storedTarget),
    )
    if (same) this.updateRow(same.id, now, { ...body, count: same.body.count + 1 })
    else this.insertRow(session, 'event', now, { ...body, count: 1 })
  }
  /** A read or a write on a terminal: counted in the session's current row, never its content. */
  count(session: SessionRow, target: AutomationLogTarget, kind: 'reads' | 'writes') {
    const now = this.now()
    const [open] = this.openRows(session, 'activity', now)
    const terminals: AutomationActivityRow['terminals'] = open?.body.terminals ?? []
    const storedTarget = this.storedTarget(target)
    let entry = terminals.find((item) => sameTarget(item, storedTarget))
    if (!entry)
      terminals.push(
        (entry = {
          runtimeId: storedTarget.runtimeId,
          windowId: storedTarget.windowId,
          connection: storedTarget.connection,
          window: storedTarget.window,
          reads: 0,
          writes: 0,
        }),
      )
    else Object.assign(entry, { connection: storedTarget.connection, window: storedTarget.window })
    entry[kind]++
    if (open) this.updateRow(open.id, now, { terminals })
    else this.insertRow(session, 'activity', now, { terminals })
    this.revision++
    // A busy session counts many times a second; the page hears of them once a second at most.
    this.publishing ??= setTimeout(() => {
      this.publishing = undefined
      this.store.publish()
    }, 1000)
    this.publishing.unref()
  }
  /**
   * Keeps the newest rows within the row and age limits; an ended session goes with its last row.
   */
  prune() {
    const { logRows, logDays } = this.settings()
    const before = this.now() - logDays * 86_400_000
    this.db.prepare('DELETE FROM automation_log WHERE ended_at<?').run(before)
    this.db
      .prepare(
        'DELETE FROM automation_log WHERE id IN (SELECT id FROM automation_log ORDER BY ended_at DESC, id DESC LIMIT -1 OFFSET ?)',
      )
      .run(logRows)
    this.db
      .prepare(
        'DELETE FROM automation_ended_sessions WHERE id NOT IN (SELECT session_id FROM automation_log)',
      )
      .run()
    // An id outlives its window only as long as the record of what it did: the same horizon.
    this.db
      .prepare('DELETE FROM automation_terminals WHERE retired_at IS NOT NULL AND retired_at<?')
      .run(before)
  }
  /** A session's timeline, newest first; with `limit`, its newest rows alone. */
  timeline(sessionId: string, limit = -1): AutomationLogRow[] {
    return this.db
      .prepare(
        'SELECT * FROM automation_log WHERE session_id=? ORDER BY ended_at DESC, id DESC LIMIT ?',
      )
      .all(sessionId, limit)
      .map(
        (row) =>
          ({
            id: Number(row.id),
            kind: row.kind,
            from: Number(row.started_at),
            to: Number(row.ended_at),
            ...JSON.parse(String(row.body)),
          }) as AutomationLogRow,
      )
  }
  /** Its reads and writes of the last hour, of every terminal together. */
  private recent(sessionId: string): { reads: number; writes: number } {
    const recent = { reads: 0, writes: 0 }
    for (const row of this.db
      .prepare(
        "SELECT body FROM automation_log WHERE session_id=? AND kind='activity' AND ended_at>=?",
      )
      .all(sessionId, this.now() - RECENT_MS))
      for (const item of JSON.parse(String(row.body))
        .terminals as AutomationActivityRow['terminals']) {
        recent.reads += item.reads
        recent.writes += item.writes
      }
    return recent
  }
  /**
   * The timeline as time windows: a row joins the window above it when its span touches that
   * window or comes within the quiet window of it, so a burst of events and counts in one stretch
   * is one dot however its kinds alternate.
   */
  private dots(rows: AutomationLogRow[]): AutomationDot[] {
    const dots: AutomationDot[] = []
    for (const row of rows) {
      const current = dots.at(-1)
      if (current && row.to >= current.from - AUTOMATION_ROW_QUIET_MS) {
        current.rows.push(row)
        current.from = Math.min(current.from, row.from)
        current.to = Math.max(current.to, row.to)
      } else dots.push({ id: row.id, from: row.from, to: row.to, rows: [row] })
    }
    return dots
  }
  /**
   * Every terminal a session touched, what it may do there now, and what it did. Terminals it was
   * granted or taken over outside the log's window are still ones it may touch, so its grants and
   * takeovers are read too; one it only visited keeps its card with no access, to grant again.
   */
  private terminals(
    session: SessionRow | EndedRow,
    rows: AutomationLogRow[],
  ): AutomationTerminalView[] {
    const ended = 'endedAt' in session
    const found = new Map<string, AutomationTerminalView>()
    const at = (target: AutomationLogTarget) => {
      const key = windowKey(target)
      let entry = found.get(key)
      if (!entry)
        found.set(
          key,
          (entry = {
            runtimeId: target.runtimeId,
            windowId: target.windowId,
            connection: target.connection,
            window: target.window,
            access: null,
            taken: false,
            exclusive: false,
            reads: 0,
            writes: 0,
            lastAt: session.createdAt,
          }),
        )
      else Object.assign(entry, { connection: target.connection, window: target.window })
      return entry
    }
    for (const row of rows)
      if (row.kind === 'activity')
        for (const item of row.terminals) {
          const entry = at(item)
          entry.reads += item.reads
          entry.writes += item.writes
          entry.lastAt = Math.max(entry.lastAt, row.to)
        }
      else if (row.target) at(row.target).lastAt = Math.max(at(row.target).lastAt, row.to)
    if (!ended) {
      for (const grant of this.grants(session.id)) at(grant).access = grant.access
      for (const takeover of this.takeovers().filter((item) => item.sessionId === session.id)) {
        const entry = at(takeover)
        entry.taken = true
        entry.once = takeover.once
        entry.lastAt = Math.max(entry.lastAt, takeover.takenAt)
      }
    }
    for (const entry of found.values()) {
      entry.exclusive = !!this.store.resolveRuntime(entry.runtimeId) && this.exclusive(entry)
      if (!ended) {
        const terminal = this.db
          .prepare(
            'SELECT id FROM automation_terminals WHERE runtime_id=? AND window_id=? AND retired_at IS NULL',
          )
          .get(entry.runtimeId, entry.windowId)
        if (terminal) entry.terminalId = String(terminal.id)
      }
    }
    return [...found.values()].sort((a, b) => b.lastAt - a.lastAt)
  }
  /** A session as the page shows it, with `dots` of its timeline (every one when not said). */
  private view(session: SessionRow | EndedRow, dots?: number): AutomationSessionView {
    const ended = 'endedAt' in session
    const rows = this.timeline(session.id)
    const timeline = this.dots(rows)
    return {
      id: session.id,
      name: session.name,
      connectionId: session.connectionId,
      ...(session.runtimeId ? { runtimeId: session.runtimeId } : {}),
      ...(session.windowId ? { windowId: session.windowId } : {}),
      preset: session.preset,
      rules: this.rules(session.id),
      createdAt: session.createdAt,
      activeAt: session.activeAt,
      ...(ended ? { ended: { at: session.endedAt, reason: session.reason } } : {}),
      grants: ended ? [] : this.grants(session.id),
      takeovers: ended
        ? []
        : this.takeovers()
            .filter((item) => item.sessionId === session.id)
            .map(({ connectionId, runtimeId, windowId, sessionId, name, takenAt }) => ({
              connectionId,
              runtimeId,
              windowId,
              sessionId,
              name,
              takenAt,
            })),
      recent: this.recent(session.id),
      terminals: this.terminals(session, rows),
      timeline: dots === undefined ? timeline : timeline.slice(0, dots),
    }
  }
  /**
   * Sessions a page at a time. Those that run are live state, so all of them are shown, newest
   * first, on every page; only the ended ones — history, and unbounded — are paged, the latest to
   * end first. `total` is what the pager counts: the ended sessions.
   */
  sessionPage(query: { size: number; page?: number }): Page<AutomationSessionView> {
    const total = Number(
      this.db.prepare('SELECT COUNT(*) AS n FROM automation_ended_sessions').get()!.n,
    )
    const page = Math.min(Math.max(1, query.page ?? 1), Math.max(1, Math.ceil(total / query.size)))
    const live = this.db
      .prepare('SELECT * FROM automation_sessions ORDER BY seq DESC')
      .all()
      .map(sessionOf)
    const ended = this.db
      // A tie on the millisecond is broken by the session's own id, so a page never shifts under
      // a reader; `rowid` would follow an insertion order nobody chose.
      .prepare(
        'SELECT * FROM automation_ended_sessions ORDER BY ended_at DESC, id DESC LIMIT ? OFFSET ?',
      )
      .all(query.size, (page - 1) * query.size)
      .map(endedOf)
    return { items: [...live, ...ended].map((item) => this.view(item, CARD_DOTS)), total, page }
  }
  /** One session, running or ended, with its whole timeline. */
  sessionView(id: string): AutomationSessionView | undefined {
    const live = this.session(id)
    if (live) return this.view(live)
    const row = this.db.prepare('SELECT * FROM automation_ended_sessions WHERE id=?').get(id)
    return row ? this.view(endedOf(row)) : undefined
  }
}
export type AutomationSession = SessionRow
