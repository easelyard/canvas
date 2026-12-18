import test from 'node:test'
import assert from 'node:assert/strict'
import type { AutomationLogRow } from '../../../../shared/automation.ts'
import { entriesOf, rawEntriesOf, rowsOf } from './automation-entries.ts'

const target = (windowId: string) => ({
  connectionId: 'src',
  runtimeId: 'runtime',
  windowId,
  connection: 'Alpha',
  window: windowId,
})
const at = (from: number, to = from) => ({ id: from, from, to })
const rows: AutomationLogRow[] = [
  {
    ...at(1),
    kind: 'event',
    count: 1,
    event: 'start',
  },
  {
    ...at(2),
    kind: 'event',
    count: 1,
    event: 'grant',
    access: 'read',
    target: target('w1'),
  },
  {
    ...at(3),
    kind: 'activity',
    terminals: [{ ...target('w1'), reads: 3, writes: 0 }],
  },
  {
    ...at(4),
    kind: 'event',
    count: 2,
    event: 'refused',
    access: 'take',
    because: 'exclusive',
    target: target('w2'),
  },
]

test('entries come most telling first: a refusal, rights, the session, activity', () => {
  assert.deepEqual(
    entriesOf(rows).map((entry) => [entry.kind, entry.count]),
    [
      ['refused', 2],
      ['grant', 1],
      ['start', 1],
      ['read', 3],
    ],
  )
})

test('one terminal’s entries leave the others out', () => {
  const selected = rowsOf(
    [
      ...rows,
      {
        ...at(5),
        kind: 'activity',
        terminals: [
          { ...target('w1'), reads: 0, writes: 1 },
          { ...target('w2'), reads: 9, writes: 0 },
        ],
      },
    ],
    target('w1'),
  )
  for (const entries of [entriesOf(selected), rawEntriesOf(selected)]) {
    assert.deepEqual(
      entries.map((entry) => entry.kind),
      ['grant', 'read', 'write'],
    )
  }
  assert.equal(rowsOf(rows, target('w2')).length, 1)
})

test('the same action on one terminal is one entry, counted', () => {
  const twice: AutomationLogRow[] = [
    { ...at(1), kind: 'event', count: 1, event: 'preset', preset: 'view' },
    { ...at(2), kind: 'event', count: 1, event: 'preset', preset: 'view' },
  ]
  // The server merges repeats in a window; the page merges any that reach it separately.
  assert.deepEqual(
    entriesOf(twice).map((entry) => entry.count),
    [2],
  )
})

test('raw entries keep every row and both sides of an activity, as they were written', () => {
  assert.deepEqual(
    rawEntriesOf(rows).map((entry) => [entry.kind, entry.count]),
    [
      ['start', 1],
      ['grant', 1],
      ['read', 3],
      ['refused', 2],
    ],
  )
  const busy: AutomationLogRow[] = [
    {
      ...at(5),
      kind: 'activity',
      terminals: [{ ...target('w1'), reads: 2, writes: 4 }],
    },
  ]
  assert.deepEqual(
    rawEntriesOf(busy).map((entry) => [entry.kind, entry.count]),
    [
      ['read', 2],
      ['write', 4],
    ],
  )
})
