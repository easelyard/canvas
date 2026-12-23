// What sessions did, as people read it back: authorization events, and counts of reads and writes,
// never their content. Repeats within a row's time window join that row.
import {
  AUTOMATION_ROW_CAP_MS,
  AUTOMATION_ROW_QUIET_MS,
  type AutomationActivityRow,
  type AutomationEvent,
  type AutomationLogRow,
  type AutomationLogTarget,
} from '../../shared/automation.ts'
import type { Store } from '../state.ts'

export const LOG_SCHEMA = [
  // A session's timeline: a row's body holds its counts or its event, with the names its terminal
  // had when it was written.
  "CREATE TABLE IF NOT EXISTS automation_log (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('activity','event')), started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, body TEXT NOT NULL)",
  'CREATE INDEX IF NOT EXISTS automation_log_session ON automation_log(session_id, kind, ended_at)',
  'CREATE INDEX IF NOT EXISTS automation_log_ended ON automation_log(ended_at)',
]

/** The span a session's recent reads and writes are counted over. */
const RECENT_MS = 3_600_000

type RowKind = AutomationLogRow['kind']

/** A target as rows keep it; callers may hold more of it. */
const targetOf = ({ terminalId, connection, window }: AutomationLogTarget) => ({
  terminalId,
  connection,
  window,
})

export class AutomationLog {
  private readonly store
  private readonly now
  private readonly counted
  private publishing?: ReturnType<typeof setTimeout>

  /** `counted` hears of every count, which is published later. */
  constructor(store: Store, now: () => number, counted: () => void) {
    this.store = store
    this.now = now
    this.counted = counted
  }

  private get db() {
    return this.store.db
  }

  /** The session's rows of this kind that what it does now may still join, newest first. */
  private openRows(sessionId: string, kind: RowKind, now: number) {
    return this.db
      .prepare(
        'SELECT id, body FROM automation_log WHERE session_id=? AND kind=? AND ended_at>=? AND started_at>? ORDER BY ended_at DESC, id DESC',
      )
      .all(sessionId, kind, now - AUTOMATION_ROW_QUIET_MS, now - AUTOMATION_ROW_CAP_MS)
      .map((row) => ({ id: Number(row.id), body: JSON.parse(String(row.body)) }))
  }

  private insert(sessionId: string, kind: RowKind, now: number, body: object) {
    this.db
      .prepare(
        'INSERT INTO automation_log(session_id,kind,started_at,ended_at,body) VALUES(?,?,?,?,?)',
      )
      .run(sessionId, kind, now, now, JSON.stringify(body))
    this.prune()
  }

  private update(id: number, now: number, body: object) {
    this.db
      .prepare('UPDATE automation_log SET ended_at=?, body=? WHERE id=?')
      .run(now, JSON.stringify(body), id)
  }

  /**
   * An authorization event. The same one from the same session on the same terminal within a
   * row's time window adds to that row's count, whatever came between.
   */
  event(sessionId: string, target: AutomationLogTarget | undefined, event: AutomationEvent) {
    const now = this.now()
    const body = { ...event, ...(target && { target: targetOf(target) }) }
    const key = (value: { target?: AutomationLogTarget }) =>
      JSON.stringify({ ...value, target: value.target?.terminalId, count: undefined })
    const same = this.openRows(sessionId, 'event', now).find((row) => key(row.body) === key(body))
    if (same) this.update(same.id, now, { ...body, count: same.body.count + 1 })
    else this.insert(sessionId, 'event', now, { ...body, count: 1 })
  }

  /** A read or a write on a terminal, counted in the session's current row. */
  count(sessionId: string, target: AutomationLogTarget, kind: 'reads' | 'writes') {
    const now = this.now()
    const [open] = this.openRows(sessionId, 'activity', now)
    const terminals: AutomationActivityRow['terminals'] = open?.body.terminals ?? []
    let entry = terminals.find((item) => item.terminalId === target.terminalId)
    if (!entry) terminals.push((entry = { ...targetOf(target), reads: 0, writes: 0 }))
    else Object.assign(entry, targetOf(target))
    entry[kind]++
    if (open) this.update(open.id, now, { terminals })
    else this.insert(sessionId, 'activity', now, { terminals })
    this.counted()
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
    const { logRows, logDays } = this.store.settings().automation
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
  }

  /** A session's timeline, newest first. */
  timeline(sessionId: string): AutomationLogRow[] {
    return this.db
      .prepare('SELECT * FROM automation_log WHERE session_id=? ORDER BY ended_at DESC, id DESC')
      .all(sessionId)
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
  recent(sessionId: string): { reads: number; writes: number } {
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
}
