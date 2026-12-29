// Automation records: sessions, their grants and takeovers, the windows a person keeps to
// themselves, and the activity log. Prompts are not records, and live with the service that waits
// for their answers.
import { randomBytes } from 'node:crypto'
import {
  AUTOMATION_ACTIVE_MS,
  readableName,
  type AutomationAccess,
  type AutomationEndReason,
  type AutomationGrant,
  type AutomationLogTarget,
  type AutomationPrompt,
  type AutomationReleaseReason,
  type AutomationSessionSummary,
  type AutomationSummary,
  type AutomationTakeover,
  type AutomationPreset,
} from '../../shared/automation.ts'
import { newId, isId, type TerminalRef } from '../../shared/ids.ts'
import { continueSequence, nextSequence } from '../sequence.ts'
import {
  defaultDecision,
  effectiveDecision,
  type Decision,
  type Edit,
  type Permission,
  type Rule,
} from '../../shared/operations.ts'
import { AutomationLog, LOG_SCHEMA } from './log.ts'
import { Refused } from './refused.ts'
import type { Store } from '../state.ts'

// Sessions keep the server's sequence (`seq`) when they started: a
// listing that began before that cannot speak of them. Their times are for people and for idling.
export const AUTOMATION_SCHEMA = [
  // A session started from a pane (its runtime's address), else from outside any pane ('').
  "CREATE TABLE automation_sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connection_id TEXT NOT NULL, runtime_id TEXT, terminal_id TEXT, pane TEXT NOT NULL, preset TEXT NOT NULL DEFAULT 'assist' CHECK(preset IN ('view','assist','auto','unsafe')), created_at INTEGER NOT NULL, active_at INTEGER NOT NULL, seq INTEGER NOT NULL)",
  "CREATE TABLE automation_rules (session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, operation TEXT NOT NULL, scope TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('allow','ask','deny')), PRIMARY KEY(session_id,operation,scope))",
  // Grants and takeovers keep the names their window had, which the log says when they end.
  "CREATE TABLE automation_grants (session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, terminal_id TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('read','take')), connection TEXT NOT NULL, window TEXT NOT NULL, PRIMARY KEY(session_id,terminal_id,access))",
  // One session at most holds a window; the session's end releases it.
  // A one-time takeover stays active until released or explicitly denied, including by View.
  'CREATE TABLE automation_takeovers (terminal_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES automation_sessions(id) ON DELETE CASCADE, taken_at INTEGER NOT NULL, active_at INTEGER NOT NULL, connection TEXT NOT NULL, window TEXT NOT NULL, once INTEGER NOT NULL, PRIMARY KEY(terminal_id))',
  'CREATE TABLE automation_exclusive (terminal_id TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY(terminal_id))',
  ...LOG_SCHEMA,
  // Sessions that ended, and why, kept while their timeline keeps any row: the page shows them,
  // and a CLI still using one is told why it ended.
  'CREATE TABLE automation_ended_sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, connection_id TEXT NOT NULL, runtime_id TEXT, terminal_id TEXT, preset TEXT NOT NULL, created_at INTEGER NOT NULL, active_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, reason TEXT NOT NULL)',
]

/** What the records of a running session and of an ended one share. */
interface SessionBase extends AutomationSessionSummary {
  preset: AutomationPreset
  createdAt: number
  activeAt: number
}
export interface AutomationSession extends SessionBase {
  pane: string
  /** The server's sequence when it started. */
  seq: number
}
/** A session that ended, which the page keeps while its timeline has any row. */
export interface EndedSession extends SessionBase {
  endedAt: number
  reason: AutomationEndReason
}
const baseOf = (row: Record<string, unknown>): SessionBase => ({
  id: String(row.id),
  name: String(row.name),
  connectionId: String(row.connection_id),
  ...(row.runtime_id ? { runtimeId: String(row.runtime_id) } : {}),
  ...(row.terminal_id ? { terminalId: String(row.terminal_id) } : {}),
  preset: row.preset as AutomationPreset,
  createdAt: Number(row.created_at),
  activeAt: Number(row.active_at),
})
const sessionOf = (row: Record<string, unknown>): AutomationSession => ({
  ...baseOf(row),
  pane: String(row.pane),
  seq: Number(row.seq),
})
const endedOf = (row: Record<string, unknown>): EndedSession => ({
  ...baseOf(row),
  endedAt: Number(row.ended_at),
  reason: row.reason as AutomationEndReason,
})

/**
 * A session's name: one line of readable text, never empty. Controls, format characters (which
 * reorder text) and line breaks become spaces, so a name cannot pass for another in a prompt.
 */
export function sessionName(value: string | undefined, fallback: string) {
  return (readableName(value ?? '') || readableName(fallback)).slice(0, 100)
}
/** A takeover with the terminal names at the time control began. */
type HeldWindow = AutomationTakeover & AutomationLogTarget & { once: boolean }
const logTargetOf = (row: Record<string, unknown>): AutomationLogTarget => ({
  terminalId: String(row.terminal_id),
  connection: String(row.connection),
  window: String(row.window),
})

const heldOf = (row: Record<string, unknown>): HeldWindow => ({
  ...logTargetOf(row),
  sessionId: String(row.session_id),
  name: String(row.name),
  takenAt: Number(row.taken_at),
  once: !!row.once,
})
const HELD =
  'SELECT t.*, s.name FROM automation_takeovers t JOIN automation_sessions s ON s.id=t.session_id'

/** What sessions do now, which no record keeps: only the service knows it. */
interface LiveState {
  /** Questions waiting for a person. */
  prompts(): AutomationPrompt[]
  /** What sessions hold, or can still undo, on canvases and in notes. */
  edits(): Edit[]
  /** Whether a session has a request in flight or a question waiting. */
  busy(sessionId: string): boolean
}

export class AutomationRecords {
  /** Moves with every change, so the Automation page knows to fetch again. */
  revision = 0
  /** Read from the service, which publishes when any of it changes. */
  live: LiveState = { prompts: () => [], edits: () => [], busy: () => false }

  /** A publish when a session's last request is a minute old, and it may be idle by then. */
  private settling?: { at: number; timer: ReturnType<typeof setTimeout> }
  /** Why takeovers ended since the service last asked, by terminal ID. */
  private released = new Map<string, AutomationReleaseReason>()

  private readonly store
  private readonly now
  readonly log: AutomationLog

  constructor(store: Store, now: () => number = Date.now) {
    this.store = store
    this.now = now
    this.log = new AutomationLog(store, now, () => this.touched())
    // Records kept from before a restart stay older than every listing read after it.
    continueSequence(
      Number(this.db.prepare('SELECT MAX(seq) AS seq FROM automation_sessions').get()?.seq ?? 0),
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

  /** Whether a session is editing the note, which keeps people's writes out. */
  noteHeld(id: string) {
    return this.live.edits().some((item) => item.kind === 'note' && item.id === id && item.active)
  }

  summary(): AutomationSummary {
    const edits = this.live.edits()
    return {
      revision: this.revision,
      sessions: this.states(edits),
      prompts: this.live.prompts(),
      takeovers: this.takeovers().map(({ terminalId }) => ({ terminalId })),
      ...(edits.length && { edits }),
    }
  }
  /**
   * The sessions that run, newest first, and whether each is at work: it holds a terminal, is
   * busy, or made a request within the last minute. A session at work only by that minute is
   * looked at again when it passes, so that every browser hears it went idle.
   */
  private states(edits: Edit[]): AutomationSummary['sessions'] {
    const now = this.now()
    const holding = new Set(this.takeovers().map((item) => item.sessionId))
    for (const edit of edits) if (edit.active) holding.add(edit.sessionId)
    let next: number | undefined
    const states = this.db
      .prepare('SELECT id, name, active_at FROM automation_sessions ORDER BY seq DESC')
      .all()
      .map((row) => {
        const id = String(row.id),
          until = Number(row.active_at) + AUTOMATION_ACTIVE_MS
        const recent = until > now
        if (recent) next = Math.min(next ?? until, until)
        const active = holding.has(id) || this.live.busy(id) || recent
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
  sessions(): AutomationSession[] {
    return this.db
      .prepare('SELECT * FROM automation_sessions ORDER BY created_at')
      .all()
      .map(sessionOf)
  }
  session(id: string): AutomationSession | undefined {
    const row = this.db.prepare('SELECT * FROM automation_sessions WHERE id=?').get(id)
    return row && sessionOf(row)
  }
  /** The session as it is now; one that ended meanwhile refuses what was asked of it. */
  require(id: string): AutomationSession {
    const session = this.session(id)
    if (!session) throw new Refused('automation-session-ended', { because: this.endedBecause(id) })
    return session
  }
  /** The sessions a connection runs. */
  sessionsOf(connectionId: string): AutomationSession[] {
    return this.sessions().filter((session) => session.connectionId === connectionId)
  }
  endedSession(id: string): EndedSession | undefined {
    const row = this.db.prepare('SELECT * FROM automation_ended_sessions WHERE id=?').get(id)
    return row && endedOf(row)
  }
  /** Ended sessions, the latest to end first. */
  endedSessions(limit: number, offset: number): EndedSession[] {
    // A tie on the millisecond is broken by the session's own id, so a page never shifts under
    // a reader; `rowid` would follow an insertion order nobody chose.
    return this.db
      .prepare(
        'SELECT * FROM automation_ended_sessions ORDER BY ended_at DESC, id DESC LIMIT ? OFFSET ?',
      )
      .all(limit, offset)
      .map(endedOf)
  }
  endedCount(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM automation_ended_sessions').get()!.n)
  }
  /** Why a session ended, while the page still keeps it. */
  endedBecause(id: string): AutomationEndReason | undefined {
    return this.endedSession(id)?.reason
  }
  /** A new id, of no session that runs or that the page keeps. */
  private newId(): string {
    let id
    do id = newId('session', randomBytes(12))
    while (this.session(id) || this.endedSession(id))
    return id
  }
  /**
   * A new session, from a pane (its runtime's address) or from outside any pane (''). Its id is
   * what every later command names; a pane may run several, each its own.
   */
  start(
    name: string,
    connectionId: string,
    runtimeId: string | undefined,
    terminalId: string | undefined,
    pane: string,
  ): AutomationSession {
    const now = this.now()
    const session: AutomationSession = {
      id: this.newId(),
      name,
      connectionId,
      ...(runtimeId ? { runtimeId } : {}),
      ...(terminalId ? { terminalId } : {}),
      pane,
      preset: 'assist',
      createdAt: now,
      activeAt: now,
      seq: nextSequence(),
    }
    this.db
      .prepare(
        'INSERT INTO automation_sessions(id,name,connection_id,runtime_id,terminal_id,pane,created_at,active_at,seq) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        session.id,
        name,
        connectionId,
        runtimeId ?? null,
        terminalId ?? null,
        pane,
        now,
        now,
        session.seq,
      )
    this.log.event(session.id, undefined, { event: 'start' })
    this.changed()
    return session
  }
  /** A request used the session: it stays alive, as does any takeover of this window. */
  active(session: AutomationSession, window?: TerminalRef) {
    const now = this.now()
    this.db.prepare('UPDATE automation_sessions SET active_at=? WHERE id=?').run(now, session.id)
    if (window)
      this.db
        .prepare('UPDATE automation_takeovers SET active_at=? WHERE terminal_id=? AND session_id=?')
        .run(now, window.terminalId, session.id)
    // Wake a previously idle session and restart its idle timer after a long request.
    const expired = now - session.activeAt >= AUTOMATION_ACTIVE_MS
    session.activeAt = now
    if (expired) this.store.publish()
  }
  rules(id: string): Rule[] {
    return this.db
      .prepare('SELECT operation, scope, decision FROM automation_rules WHERE session_id=?')
      .all(id)
      .map((row) => ({
        operation: row.operation as Permission,
        decision: row.decision as Decision,
        ...(row.scope ? { scope: String(row.scope) } : {}),
      }))
  }
  exactRule(id: string, operation: Permission, scope: string): Decision | undefined {
    const match = this.db
      .prepare(
        'SELECT decision FROM automation_rules WHERE session_id=? AND operation=? AND scope=?',
      )
      .get(id, operation, scope)
    return match?.decision as Decision | undefined
  }
  rule(id: string, operation: Permission, target: string): Decision | undefined {
    const match = this.db
      .prepare(
        "SELECT decision FROM automation_rules WHERE session_id=? AND operation=? AND scope IN ('',?) ORDER BY scope DESC LIMIT 1",
      )
      .get(id, operation, target)
    return match?.decision as Decision | undefined
  }
  /** What the session's preset and rules say of an operation on an object ('' for any). */
  decision(session: AutomationSession, operation: Permission, target: string): Decision {
    if (isId('terminal', target)) {
      if (operation === 'terminals.read' || operation === 'terminals.take') {
        const fallback = defaultDecision(session.preset, operation)
        if (fallback === 'deny' || this.terminalBlocked(session.id, target)) return 'deny'
        const exact = this.exactRule(session.id, operation, target)
        if (exact) return exact
        const access: AutomationAccess = operation === 'terminals.read' ? 'read' : 'take'
        if (this.granted(session.id, { terminalId: target }, access)) return 'allow'
        const global = this.exactRule(session.id, operation, '')
        if (global) return global
        if (
          operation === 'terminals.read' &&
          this.takeover({ terminalId: target })?.sessionId === session.id
        )
          return 'allow'
        return fallback
      }
      if (this.terminalBlocked(session.id, target)) return 'deny'
    }
    return effectiveDecision(session.preset, operation, this.rule(session.id, operation, target))
  }
  /** An explicit block on this window also covers operations outside its input channel. */
  private terminalBlocked(session: string, terminal: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM automation_rules WHERE session_id=? AND scope=? AND operation='terminals.read' AND decision='deny'",
      )
      .get(session, terminal)
  }
  objectName(id: string) {
    if (isId('terminal', id)) return this.store.directory.find(id)?.name ?? ''
    if (isId('canvas', id)) return this.store.canvases.get(id)?.name ?? ''
    if (isId('asset', id)) return this.store.assets.get(id)?.name ?? ''
    if (isId('runtime', id)) return this.store.resolveRuntime(id)?.runtime.name ?? ''
    return this.store.canvases.note(id)?.title ?? ''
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
    if (!this.session(id)) return false
    using transaction = this.store.begin()
    this.applyRules(id, target, rules, terminal)
    transaction.commit()
    this.changed()
    return true
  }
  private applyRules(
    id: string,
    target: string,
    rules: ReadonlyArray<{ operation: Permission; decision: Decision | null }>,
    terminal?: AutomationLogTarget,
  ) {
    for (const { operation, decision } of rules) {
      if (!decision)
        this.db
          .prepare('DELETE FROM automation_rules WHERE session_id=? AND operation=? AND scope=?')
          .run(id, operation, target)
      else
        this.db
          .prepare(
            'INSERT OR REPLACE INTO automation_rules(session_id,operation,scope,decision) VALUES(?,?,?,?)',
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
    this.log.event(id, terminal, {
      event: 'operation',
      operation,
      label: target ? readableName(terminal?.window ?? this.objectName(target)) : '*',
      objectId: target || undefined,
      result: decision ?? 'reset',
    })
  }
  setPreset(id: string, preset: AutomationPreset, log = true): boolean {
    const session = this.session(id)
    if (!session || session.preset === preset) return !!session
    this.db.prepare('UPDATE automation_sessions SET preset=? WHERE id=?').run(preset, id)
    if (log) this.log.event(id, undefined, { event: 'preset', preset })
    this.changed()
    return true
  }
  /** Ends sessions, releasing their takeovers; says whether any ended. */
  end(
    matches: (session: AutomationSession) => boolean,
    reason: AutomationEndReason,
    publish = true,
  ): boolean {
    const ending = this.sessions().filter(matches)
    if (!ending.length) return false
    using transaction = this.store.begin()
    for (const session of ending) {
      for (const takeover of this.takeoversOf(session.id)) {
        this.log.event(session.id, takeover, { event: 'release', reason: 'ended' })
        this.released.set(takeover.terminalId, 'ended')
      }
      this.log.event(session.id, undefined, { event: 'end', reason })
      // Its grants and takeovers go with its row; the page keeps what it was.
      this.db
        .prepare(
          'INSERT INTO automation_ended_sessions(id,name,connection_id,runtime_id,terminal_id,preset,created_at,active_at,ended_at,reason) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          session.id,
          session.name,
          session.connectionId,
          session.runtimeId ?? null,
          session.terminalId ?? null,
          session.preset,
          session.createdAt,
          session.activeAt,
          this.now(),
          reason,
        )
      this.db.prepare('DELETE FROM automation_sessions WHERE id=?').run(session.id)
    }
    transaction.commit()
    if (publish) this.changed()
    else this.touched()
    return true
  }
  /**
   * Forgets a session the page keeps as history, with everything it did. A session that runs is
   * not history — ending it is what the page offers — and an id it does not keep finds nothing.
   */
  forget(id: string): boolean {
    if (!this.endedSession(id)) return false
    this.db.prepare('DELETE FROM automation_log WHERE session_id=?').run(id)
    this.db.prepare('DELETE FROM automation_ended_sessions WHERE id=?').run(id)
    this.changed()
    return true
  }
  /** Forgets every session the page keeps as history, with their timelines; says how many. */
  forgetHistory(): number {
    const kept = this.endedCount()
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
  granted(sessionId: string, window: TerminalRef, access: AutomationAccess): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM automation_grants WHERE session_id=? AND terminal_id=? AND access IN (?,'take')",
      )
      .get(sessionId, window.terminalId, access)
  }
  grant(sessionId: string, target: AutomationLogTarget, access: AutomationAccess) {
    this.insertGrant(sessionId, target, access)
    this.changed()
  }
  private insertGrant(sessionId: string, target: AutomationLogTarget, access: AutomationAccess) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO automation_grants(session_id,terminal_id,access,connection,window) VALUES(?,?,?,?,?)',
      )
      .run(sessionId, target.terminalId, access, target.connection, target.window)
    this.log.event(sessionId, target, { event: 'grant', access })
  }
  /**
   * What a session may do on one window, as a person sets it: nothing, reading it, or taking it
   * over (which reads too). The window keeps one grant, so a level change replaces the other.
   */
  setGrant(sessionId: string, target: AutomationLogTarget, access: AutomationAccess | null) {
    if (!this.session(sessionId)) return false
    using transaction = this.store.begin()
    const changed = this.applyGrant(sessionId, target, access)
    transaction.commit()
    if (changed) this.changed()
    return true
  }
  /** Atomically sets a session's grant and per-terminal deny rules for one window. */
  setTerminalAccess(
    sessionId: string,
    target: AutomationLogTarget,
    access: AutomationAccess | 'deny' | null,
  ) {
    if (!this.session(sessionId)) return false
    using transaction = this.store.begin()
    const grant = access === 'deny' ? null : access
    const grantChanged = this.applyGrant(sessionId, target, grant)
    const id = target.terminalId
    const decisions = [
      { operation: 'terminals.read', decision: access === 'deny' ? 'deny' : null },
      {
        operation: 'terminals.take',
        decision: access === 'deny' || access === 'read' ? 'deny' : null,
      },
    ] as const
    const rules = decisions.filter(
      ({ operation, decision }) => decision || this.exactRule(sessionId, operation, id),
    )
    if (rules.length) this.applyRules(sessionId, id, rules, target)
    transaction.commit()
    if (grantChanged || rules.length) this.changed()
    return true
  }
  private applyGrant(
    sessionId: string,
    target: AutomationLogTarget,
    access: AutomationAccess | null,
  ) {
    const have = this.grants(sessionId).filter((item) => item.terminalId === target.terminalId)
    const revoked = have.filter((item) => item.access !== access)
    for (const grant of revoked) this.deleteGrant(sessionId, target, grant.access)
    const add = access && !have.some((item) => item.access === access)
    if (add) this.insertGrant(sessionId, target, access)
    return Boolean(add || revoked.length)
  }
  private deleteGrant(sessionId: string, window: TerminalRef, access: AutomationAccess): boolean {
    const row = this.db
      .prepare(
        'DELETE FROM automation_grants WHERE session_id=? AND terminal_id=? AND access=? RETURNING *',
      )
      .get(sessionId, window.terminalId, access)
    if (row) this.log.event(sessionId, logTargetOf(row), { event: 'grant-revoked', access })
    return !!row
  }

  // Takeovers.
  takeovers(): HeldWindow[] {
    return this.db.prepare(`${HELD} ORDER BY t.taken_at`).all().map(heldOf)
  }
  takeoversOf(sessionId: string): HeldWindow[] {
    return this.db
      .prepare(`${HELD} WHERE t.session_id=? ORDER BY t.taken_at`)
      .all(sessionId)
      .map(heldOf)
  }
  takeover({ terminalId }: TerminalRef): HeldWindow | undefined {
    const row = this.db.prepare(`${HELD} WHERE t.terminal_id=?`).get(terminalId)
    return row && heldOf(row)
  }
  /** Why takeovers ended since this was last asked, which the service follows on every change. */
  releasedSince(): ReadonlyMap<string, AutomationReleaseReason> {
    const released = this.released
    this.released = new Map()
    return released
  }
  /**
   * Takes the window for the session, which the caller has checked that no one else holds; `once`
   * when a person allowed only this take.
   */
  take(session: AutomationSession, target: AutomationLogTarget, once = false) {
    const held = this.takeover(target)
    if (this.exclusive(target) || (held && held.sessionId !== session.id))
      throw new Error('the window is held by someone else')
    if (held) return
    const now = this.now()
    this.db
      .prepare(
        'INSERT INTO automation_takeovers(terminal_id,session_id,taken_at,active_at,connection,window,once) VALUES(?,?,?,?,?,?,?)',
      )
      .run(target.terminalId, session.id, now, now, target.connection, target.window, once ? 1 : 0)
    this.log.event(session.id, target, { event: 'take' })
    this.changed()
  }
  /** Releases the window; with a session, only that session's takeover. */
  release(window: TerminalRef, reason: AutomationReleaseReason, sessionId?: string): boolean {
    return this.releaseAll([window], reason, sessionId)
  }
  /** Releases these windows as one change. */
  releaseAll(
    windows: readonly TerminalRef[],
    reason: AutomationReleaseReason,
    sessionId?: string,
  ): boolean {
    let released = false
    for (const window of windows) released = this.releaseRow(window, reason, sessionId) || released
    if (released) this.changed()
    return released
  }
  /** A broken watch ends authority. Terminal identity and human locks survive. */
  loseRuntime(runtimeId: string): boolean {
    let changed = this.end(
      (session) => session.runtimeId === runtimeId && !!session.terminalId,
      'lost',
      false,
    )
    const revoke = this.db.prepare('DELETE FROM automation_grants WHERE terminal_id=?')
    for (const space of this.store.directory.spaces(runtimeId))
      for (const { id: terminalId } of space.terminals) {
        changed = this.releaseRow({ terminalId }, 'lost') || changed
        changed = !!revoke.run(terminalId).changes || changed
      }
    if (changed) this.changed()
    return changed
  }
  /** A session's originating runtime plus runtimes on which sessions hold rights. */
  referenced(): Set<string> {
    const ids = new Set(
      this.sessions().flatMap((session) =>
        session.terminalId && session.runtimeId ? [session.runtimeId] : [],
      ),
    )
    for (const row of this.db
      .prepare(
        'SELECT terminal_id FROM automation_grants UNION SELECT terminal_id FROM automation_takeovers',
      )
      .all()) {
      const terminal = this.store.directory.find(String(row.terminal_id))
      if (terminal) ids.add(terminal.runtimeId)
    }
    return ids
  }
  private releaseRow(
    window: TerminalRef,
    reason: AutomationReleaseReason,
    sessionId?: string,
  ): boolean {
    const held = this.takeover(window)
    if (!held || (sessionId && held.sessionId !== sessionId)) return false
    this.db.prepare('DELETE FROM automation_takeovers WHERE terminal_id=?').run(window.terminalId)
    this.released.set(window.terminalId, reason)
    this.log.event(held.sessionId, held, { event: 'release', reason })
    return true
  }
  /** Takeovers whose session has not used the window for this long, oldest first. */
  idleTakeovers(idleMs: number): TerminalRef[] {
    return this.db
      .prepare('SELECT terminal_id FROM automation_takeovers WHERE active_at<=?')
      .all(this.now() - idleMs)
      .map((row) => ({
        terminalId: String(row.terminal_id),
      }))
  }

  // Windows a person keeps to themselves.
  /** The windows people keep to themselves. */
  exclusiveWindows(): TerminalRef[] {
    return this.db
      .prepare('SELECT terminal_id FROM automation_exclusive ORDER BY since')
      .all()
      .map((row) => ({
        terminalId: String(row.terminal_id),
      }))
  }
  exclusive(window: TerminalRef): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM automation_exclusive WHERE terminal_id=?')
      .get(window.terminalId)
  }
  /**
   * A person keeps the window: any takeover ends at once, and with it the taking session's
   * permission to take it again. Ending only clears the mark.
   */
  setExclusive(window: TerminalRef, on: boolean): boolean {
    if (!on) {
      const removed = this.db
        .prepare('DELETE FROM automation_exclusive WHERE terminal_id=?')
        .run(window.terminalId).changes
      if (removed) this.changed()
      return removed > 0
    }
    // One change: no one is ever told the window is let go and not kept.
    using transaction = this.store.begin()
    const held = this.takeover(window)
    if (held) {
      this.releaseRow(window, 'revoked')
      this.db
        .prepare(
          "DELETE FROM automation_grants WHERE session_id=? AND terminal_id=? AND access='take'",
        )
        .run(held.sessionId, window.terminalId)
    }
    this.db
      .prepare('INSERT OR IGNORE INTO automation_exclusive(terminal_id,since) VALUES(?,?)')
      .run(window.terminalId, this.now())
    transaction.commit()
    this.changed()
    return held !== undefined
  }

  /** An originating pane can close while the terminal still has other panes. */
  observe(
    { runtimeId }: { runtimeId: string },
    listed: { windows: ReadonlySet<string>; panes: ReadonlySet<string> },
    read: number,
  ) {
    return this.end(
      (session) =>
        session.runtimeId === runtimeId &&
        session.seq <= read &&
        ((!!session.terminalId && !listed.windows.has(session.terminalId)) ||
          (!!session.pane && !listed.panes.has(session.pane))),
      'terminal',
    )
  }
  /** Directory changes remove all authority over a retired ID. Historical rows keep it. */
  removeWindows(runtimeId: string, closed: ReadonlySet<string>) {
    let changed = this.end(
      (session) => session.runtimeId === runtimeId && closed.has(session.terminalId ?? ''),
      'terminal',
      false,
    )
    for (const terminalId of closed) {
      changed = this.releaseRow({ terminalId }, 'closed') || changed
      for (const table of ['automation_grants', 'automation_exclusive'])
        changed =
          !!this.db.prepare(`DELETE FROM ${table} WHERE terminal_id=?`).run(terminalId).changes ||
          changed
      changed =
        !!this.db.prepare('DELETE FROM automation_rules WHERE scope=?').run(terminalId).changes ||
        changed
    }
    if (changed) this.touched()
    return changed
  }
  removeRuntime(runtimeId: string, reason: 'runtime' | 'runtime-changed' = 'runtime') {
    this.end((session) => session.runtimeId === runtimeId, reason, false)
  }
  removeConnection(connectionId: string, reason: 'connection' | 'changed' = 'connection') {
    this.end((session) => session.connectionId === connectionId, reason, false)
  }
}
