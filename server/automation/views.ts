// Sessions as the Automation page shows them, built from their records and their log.
import {
  AUTOMATION_ROW_QUIET_MS,
  type AutomationDot,
  type AutomationLogRow,
  type AutomationLogTarget,
  type AutomationSessionView,
  type AutomationTerminalView,
} from '../../shared/automation.ts'
import type { Page } from '../../shared/paging.ts'
import type { AutomationRecords, AutomationSession, EndedSession } from './records.ts'

/** How many of its newest time windows a session's card shows. */
const CARD_DOTS = 3

/**
 * Sessions a page at a time. Those that run are live state, so all of them are shown, newest
 * first, on every page; only the ended ones — history, and unbounded — are paged, the latest to
 * end first. `total` is what the pager counts: the ended sessions.
 */
export function sessionPage(
  records: AutomationRecords,
  query: { size: number; page?: number },
): Page<AutomationSessionView> {
  const total = records.endedCount()
  const page = Math.min(Math.max(1, query.page ?? 1), Math.max(1, Math.ceil(total / query.size)))
  const live = records.sessions().sort((a, b) => b.seq - a.seq)
  const ended = records.endedSessions(query.size, (page - 1) * query.size)
  return {
    items: [...live, ...ended].map((session) => {
      const view = viewOf(records, session)
      return { ...view, timeline: view.timeline.slice(0, CARD_DOTS) }
    }),
    total,
    page,
  }
}

/** One session, running or ended, with its whole timeline. */
export function sessionView(
  records: AutomationRecords,
  id: string,
): AutomationSessionView | undefined {
  const session = records.session(id) ?? records.endedSession(id)
  return session && viewOf(records, session)
}

function viewOf(
  records: AutomationRecords,
  session: AutomationSession | EndedSession,
): AutomationSessionView {
  const ended = 'endedAt' in session
  const rows = records.log.timeline(session.id)
  return {
    id: session.id,
    name: session.name,
    connectionId: session.connectionId,
    ...(session.runtimeId ? { runtimeId: session.runtimeId } : {}),
    ...(session.terminalId ? { terminalId: session.terminalId } : {}),
    preset: session.preset,
    rules: records.rules(session.id),
    createdAt: session.createdAt,
    activeAt: session.activeAt,
    ...(ended ? { ended: { at: session.endedAt, reason: session.reason } } : {}),
    grants: records.grants(session.id),
    takeovers: records.takeoversOf(session.id).map(({ terminalId, sessionId, name, takenAt }) => ({
      terminalId,
      sessionId,
      name,
      takenAt,
    })),
    recent: records.log.recent(session.id),
    terminals: terminalViews(records, session, rows),
    timeline: dotsOf(rows),
  }
}

/**
 * The timeline as time windows: a row joins the window above it when its span touches that
 * window or comes within the quiet window of it, so a burst of events and counts in one stretch
 * is one dot however its kinds alternate.
 */
function dotsOf(rows: AutomationLogRow[]): AutomationDot[] {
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
function terminalViews(
  records: AutomationRecords,
  session: AutomationSession | EndedSession,
  rows: AutomationLogRow[],
): AutomationTerminalView[] {
  const found = new Map<string, AutomationTerminalView>()
  /** The terminal's entry, under the names it had last, and active no earlier than `at`. */
  const touch = ({ terminalId, connection, window }: AutomationLogTarget, at = 0) => {
    const entry = found.getOrInsertComputed(terminalId, () => ({
      terminalId,
      connection,
      window,
      access: null,
      taken: false,
      exclusive: false,
      reads: 0,
      writes: 0,
      lastAt: session.createdAt,
    }))
    entry.lastAt = Math.max(entry.lastAt, at)
    return Object.assign(entry, { connection, window })
  }
  for (const row of rows)
    if (row.kind === 'activity')
      for (const item of row.terminals) {
        const entry = touch(item, row.to)
        entry.reads += item.reads
        entry.writes += item.writes
      }
    else if (row.target) touch(row.target, row.to)
  for (const grant of records.grants(session.id)) touch(grant).access = grant.access
  for (const takeover of records.takeoversOf(session.id))
    Object.assign(touch(takeover, takeover.takenAt), { taken: true, once: takeover.once })
  if (!('endedAt' in session))
    for (const entry of found.values()) entry.exclusive = records.exclusive(entry)
  return [...found.values()].sort((a, b) => b.lastAt - a.lastAt)
}
