import type {
  AutomationEventRow,
  AutomationLogRow,
  AutomationLogTarget,
} from '../../../../shared/automation.ts'

// What a timeline says, whichever rows it is built from: a session's rows, or one terminal's. The
// same action on the same terminal is one entry with its count, so a burst reads as one line.

export type AutomationEntryKind =
  | 'operation'
  | 'refused'
  | 'preset'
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
  /** Unique in its list. */
  key: string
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
  operation: 2,
  refused: 0,
  preset: 1,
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
  a?.terminalId === b?.terminalId

/** What makes two rows the same event: all it says but its counts and time. */
function sameEvent(row: AutomationEventRow) {
  const { id: _id, from: _from, to: _to, count: _count, target, ...event } = row
  return JSON.stringify([event, target?.terminalId])
}

/** Every row as it was written: an event is one entry, an activity one per terminal and direction. */
export const rawEntriesOf = (rows: readonly AutomationLogRow[]): AutomationEntry[] =>
  rows.flatMap<AutomationEntry>((row) => {
    if (row.kind === 'event')
      return {
        key: `event:${row.id}`,
        kind: row.event,
        target: row.target,
        row,
        count: row.count,
        at: row.to,
      }
    return row.terminals.flatMap((target) =>
      (['read', 'write'] as const)
        .map((kind) => ({
          key: `${kind}:${target.terminalId}:${row.id}`,
          kind,
          target,
          count: kind === 'read' ? target.reads : target.writes,
          at: row.to,
        }))
        .filter((entry) => entry.count),
    )
  })

/** The same action on the same terminal as one entry, the most telling first, then most often. */
export function entriesOf(rows: readonly AutomationLogRow[]): AutomationEntry[] {
  const entries = new Map<string, AutomationEntry>()
  for (const entry of rawEntriesOf(rows)) {
    const same = entry.row ? sameEvent(entry.row) : `${entry.kind}:${entry.target?.terminalId}`
    const found = entries.get(same)
    if (found) found.count += entry.count
    else entries.set(same, entry)
  }
  return [...entries.values()].sort(
    (a, b) => importance[a.kind] - importance[b.kind] || b.count - a.count || b.at - a.at,
  )
}

type Translate = (key: string, params?: Record<string, unknown>) => string

function outcome(result: string, tr: Translate) {
  if (result === 'ok') return ''
  if (['allow', 'ask', 'deny'].includes(result)) return tr('automation.' + result)
  if (['session', 'once', 'expired'].includes(result)) return tr('automation.answer.' + result)
  const known = [
    'conflict',
    'revoked',
    'reset',
    'undo',
    'denied',
    'forbidden',
    'taken',
    'not-taken',
    'timeout',
  ]
  return tr('automation.outcome.' + (known.includes(result) ? result : 'failed'))
}

/**
 * An entry's words, in the page's language: a count of reads or writes says its own, an event says
 * what happened. The same text serves a card's line and a session's page.
 */
export function entryLabel(entry: AutomationEntry, tr: Translate): string {
  if (entry.kind === 'read') return tr('automation.reads', { count: entry.count })
  if (entry.kind === 'write') return tr('automation.writes', { count: entry.count })
  const row = entry.row
  if (!row) return ''
  switch (row.event) {
    case 'operation': {
      const result = row.result.replace(/^automation-/u, '')
      let target = row.label === '*' ? tr('automation.all') : row.label
      if (row.target) {
        const prefix = row.target.connection + ' / ' + row.target.window
        target =
          target === row.target.window
            ? ''
            : target.startsWith(prefix)
              ? target.slice(prefix.length).replace(/^ \/ /u, '')
              : target
      }
      return [
        tr('automation.ops.' + row.operation.replace('.', '_')),
        target === row.operation ? '' : target,
        outcome(result, tr),
      ]
        .filter(Boolean)
        .join(' · ')
    }
    case 'start':
      return tr('automation.event.start')
    case 'end':
      return tr(`automation.endReason.${row.reason}`)
    case 'answer':
      return tr(`automation.event.answer.${row.access}`, {
        answer: tr(`automation.answer.${row.answer}`),
      })
    case 'preset':
      return tr('automation.event.preset', { preset: tr(`automation.preset.${row.preset}`) })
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

/** An activity row may include several terminals. Filter before either timeline mode reads it. */
export function rowsOf(
  rows: readonly AutomationLogRow[],
  target?: AutomationLogTarget,
  objectId?: string,
) {
  return rows.flatMap<AutomationLogRow>((row) => {
    if (row.kind === 'event') {
      if (!row.target && row.event === 'operation' && objectId)
        return row.objectId === objectId ? [row] : []
      return target && sameTarget(row.target, target) ? [row] : []
    }
    if (!target) return []
    const terminals = row.terminals.filter((item) => sameTarget(item, target))
    return terminals.length ? [{ ...row, terminals }] : []
  })
}

// A compact time window leads with its ending. Keep activity counts in display order.
export function summaryOfRows(rows: readonly AutomationLogRow[], tr: Translate): string {
  const counts = { operation: 0, refused: 0, rights: 0, takeover: 0, answer: 0, read: 0, write: 0 }
  let started = false
  let end = ''
  for (const row of rows) {
    if (row.kind === 'activity') {
      for (const terminal of row.terminals) {
        counts.read += terminal.reads
        counts.write += terminal.writes
      }
    } else if (row.event === 'end') end = tr(`automation.endReason.${row.reason}`)
    else if (row.event === 'start') started = true
    else if (row.event === 'take' || row.event === 'release') counts.takeover += row.count
    else if (row.event === 'operation' || row.event === 'answer' || row.event === 'refused')
      counts[row.event] += row.count
    else counts.rights += row.count
  }
  const parts = end ? [end] : []
  for (const [kind, count] of Object.entries(counts))
    if (count) parts.push(tr(`automation.summary.${kind}`, { count }))
  if (started && !end) parts.push(tr('automation.event.start'))
  return parts.join(' · ')
}
