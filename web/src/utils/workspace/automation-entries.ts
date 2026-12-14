import type {
  AutomationEventRow,
  AutomationLogRow,
  AutomationLogTarget,
} from '../../../../shared/automation.ts'

// What a timeline says, whichever rows it is built from: a session's rows, or one terminal's. The
// same action on the same terminal is one entry with its count, so a burst reads as one line.

export type AutomationEntryKind =
  | 'refused'
  | 'trust'
  | 'grant'
  | 'grant-revoked'
  | 'answer'
  | 'take'
  | 'release'
  | 'start'
  | 'end'
  | 'read'
  | 'write'

export interface AutomationEntry {
  kind: AutomationEntryKind
  /** The terminal it happened on, when it names one. */
  target?: AutomationLogTarget
  /** The row it speaks for: an event's own words are this row's. */
  row?: AutomationEventRow
  count: number
  /** When it last happened. */
  at: number
}

/** What a person looks for first, top to bottom: a refusal, rights, the session's life, activity. */
const importance: Record<AutomationEntryKind, number> = {
  refused: 0,
  trust: 1,
  grant: 1,
  'grant-revoked': 1,
  answer: 1,
  take: 1,
  release: 1,
  start: 2,
  end: 2,
  read: 3,
  write: 3,
}

const sameTarget = (a?: AutomationLogTarget, b?: AutomationLogTarget) =>
  a?.runtimeId === b?.runtimeId && a?.windowId === b?.windowId
const targetKey = (target?: AutomationLogTarget) =>
  target ? `${target.runtimeId}/${target.windowId}` : ''
/** An event's identity without its counts and time: what makes two rows the same event. */
function eventKey(row: AutomationEventRow) {
  const { event, target, id: _id, from: _from, to: _to, kind: _kind, count: _count, ...rest } = row
  return `${event}:${JSON.stringify(rest)}:${targetKey(target)}`
}

/**
 * The entries of these rows, merged by action and terminal and ordered by importance. With
 * `only`, one terminal's alone: that is how a terminal's own timeline reads.
 */
export function entriesOf(
  rows: readonly AutomationLogRow[],
  only?: AutomationLogTarget,
): AutomationEntry[] {
  const entries = new Map<string, AutomationEntry>()
  const add = (key: string, entry: AutomationEntry) => {
    const found = entries.get(key)
    if (found) found.count += entry.count
    else entries.set(key, entry)
  }
  for (const row of rows)
    if (row.kind === 'activity') {
      for (const item of row.terminals) {
        if (only && !sameTarget(item, only)) continue
        if (item.reads)
          add(`read:${targetKey(item)}`, {
            kind: 'read',
            target: item,
            count: item.reads,
            at: row.to,
          })
        if (item.writes)
          add(`write:${targetKey(item)}`, {
            kind: 'write',
            target: item,
            count: item.writes,
            at: row.to,
          })
      }
    } else {
      if (only && !sameTarget(row.target, only)) continue
      add(eventKey(row), {
        kind: row.event,
        target: row.target,
        row,
        count: row.count,
        at: row.to,
      })
    }
  // Most telling first, then the most often, then the latest.
  return [...entries.values()].sort(
    (a, b) => importance[a.kind] - importance[b.kind] || b.count - a.count || b.at - a.at,
  )
}

/**
 * An entry's words, in the page's language: a count of reads or writes says its own, an event says
 * what happened. The same text serves a card's line and a session's page.
 */
export function entryLabel(
  entry: AutomationEntry,
  tr: (key: string, params?: Record<string, unknown>) => string,
): string {
  if (entry.kind === 'read') return tr('automation.reads', { count: entry.count })
  if (entry.kind === 'write') return tr('automation.writes', { count: entry.count })
  const row = entry.row
  if (!row) return ''
  switch (row.event) {
    case 'start':
      return tr('automation.event.start')
    case 'end':
      return tr('automation.event.end', { reason: tr(`automation.endReason.${row.reason}`) })
    case 'answer':
      return tr(`automation.event.answer.${row.access}`, {
        answer: tr(`automation.answer.${row.answer}`),
      })
    case 'trust':
      return tr('automation.event.trust', { trust: tr(`automation.trust.${row.trust}`) })
    case 'grant':
      return tr('automation.event.grant', { access: tr(`automation.grant.${row.access}`) })
    case 'grant-revoked':
      return tr(`automation.event.revoked.${row.access}`)
    case 'take':
      return tr('automation.event.take')
    case 'release':
      return tr('automation.event.release', {
        reason: tr(`automation.releaseReason.${row.reason}`),
      })
    case 'refused':
      return tr(`automation.event.refused.${row.because}`)
  }
}

/** The rows that concern one terminal, newest first. */
export const rowsOf = (rows: readonly AutomationLogRow[], target: AutomationLogTarget) =>
  rows.filter((row) =>
    row.kind === 'activity'
      ? row.terminals.some((item) => sameTarget(item, target))
      : sameTarget(row.target, target),
  )

/** What a card's one line counts: the kinds of action, folded together, most telling first. */
export type AutomationSummaryKind =
  'refused' | 'rights' | 'takeover' | 'answer' | 'lifecycle' | 'read' | 'write'
const summaryOf: Record<AutomationEntryKind, AutomationSummaryKind> = {
  refused: 'refused',
  trust: 'rights',
  grant: 'rights',
  'grant-revoked': 'rights',
  answer: 'answer',
  take: 'takeover',
  release: 'takeover',
  start: 'lifecycle',
  end: 'lifecycle',
  read: 'read',
  write: 'write',
}
const summaryOrder: Record<AutomationSummaryKind, number> = {
  refused: 0,
  rights: 1,
  takeover: 2,
  answer: 3,
  read: 4,
  write: 5,
  lifecycle: 6,
}

/**
 * A window's actions folded into the kinds a card counts: two grants and a revocation are three
 * rights changes, five writes are five writes. A page lists the actions themselves; this is the
 * card's line.
 */
export function summaryOfRows(
  rows: readonly AutomationLogRow[],
): Array<{ kind: AutomationSummaryKind; count: number }> {
  const counts = new Map<AutomationSummaryKind, number>()
  for (const entry of entriesOf(rows)) {
    const kind = summaryOf[entry.kind]
    counts.set(kind, (counts.get(kind) ?? 0) + entry.count)
  }
  return [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => summaryOrder[a.kind] - summaryOrder[b.kind])
}

/**
 * Every row as it was written, one line each: an activity row's reads and writes stay apart, and
 * a burst is as many lines as the server kept. This is the timeline's raw form, beside the folded
 * entries a page shows by default.
 */
export function rawEntriesOf(
  rows: readonly AutomationLogRow[],
  only?: AutomationLogTarget,
): Array<AutomationEntry & { key: string }> {
  const entries: Array<AutomationEntry & { key: string }> = []
  for (const row of rows)
    if (row.kind === 'activity') {
      for (const item of row.terminals) {
        if (only && !sameTarget(item, only)) continue
        if (item.reads)
          entries.push({
            key: `read:${targetKey(item)}:${row.id}`,
            kind: 'read',
            target: item,
            count: item.reads,
            at: row.to,
          })
        if (item.writes)
          entries.push({
            key: `write:${targetKey(item)}:${row.id}`,
            kind: 'write',
            target: item,
            count: item.writes,
            at: row.to,
          })
      }
    } else {
      if (only && !sameTarget(row.target, only)) continue
      entries.push({
        key: `event:${row.id}`,
        kind: row.event,
        target: row.target,
        row,
        count: row.count,
        at: row.to,
      })
    }
  return entries
}
