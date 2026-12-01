import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AutomationRecords } from './automation-records.ts'
import { Store, type Source } from './state.ts'
import type { AutomationActivityRow, AutomationEventRow } from '../shared/automation.ts'

const minute = 60_000
const source: Source = { id: randomUUID(), name: 'Alpha', runtime: 'hc', transport: 'local' }
const window = (windowId: string) => ({ sourceId: source.id, windowId })
const target = (windowId: string) => ({
  ...window(windowId),
  connection: 'Alpha',
  window: windowId,
})

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-automation-records-'))
  const store = new Store(join(root, 'canvas.db'))
  store.put('source', source)
  t.after(async () => {
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  const clock = { now: 1_000_000 }
  const records = new AutomationRecords(store, () => clock.now)
  return { store, records, clock }
}
const activity = (records: AutomationRecords) =>
  records.logRows().filter((row): row is AutomationActivityRow => row.kind === 'activity')
const events = (records: AutomationRecords) =>
  records.logRows().filter((row): row is AutomationEventRow => row.kind === 'event')

test('activity rows gather a session’s reads and writes per terminal: 5 minutes quiet or 1 hour ends one', async (t) => {
  const { records, clock } = await fixture(t)
  const session = records.start('agent', source.id, 'origin')
  records.count(session, target('w1'), 'reads')
  clock.now += 4 * minute
  records.count(session, target('w1'), 'writes')
  records.count(session, target('w2'), 'reads')
  assert.equal(activity(records).length, 1)
  assert.deepEqual(
    activity(records)[0]!.terminals.map(({ windowId, reads, writes }) => [windowId, reads, writes]),
    [
      ['w1', 1, 1],
      ['w2', 1, 0],
    ],
  )
  // A gap of more than five minutes starts a row.
  clock.now += 5 * minute + 1
  records.count(session, target('w1'), 'reads')
  assert.equal(activity(records).length, 2)
  // A steady stream still ends its row after an hour.
  for (let elapsed = 0; elapsed < 61; elapsed += 4) {
    clock.now += 4 * minute
    records.count(session, target('w1'), 'reads')
  }
  assert.equal(activity(records).length, 3)
  const [latest, full] = activity(records)
  assert.ok(full!.to - full!.from < 60 * minute)
  assert.ok(latest!.from > full!.to)
  // No key content, ever: only counts and names.
  assert.deepEqual(Object.keys(full!.terminals[0]!).sort(), [
    'connection',
    'reads',
    'sourceId',
    'window',
    'windowId',
    'writes',
  ])
})

test('repeated authorization events merge into one row with a count, apart from the activity', async (t) => {
  const { records, clock } = await fixture(t)
  const session = records.start('agent', source.id)
  for (let index = 0; index < 3; index++) {
    records.log(session, target('w1'), { event: 'answer', access: 'read', answer: 'once' })
    clock.now += minute
  }
  records.log(session, target('w2'), { event: 'answer', access: 'read', answer: 'once' })
  records.log(session, target('w2'), { event: 'answer', access: 'read', answer: 'deny' })
  records.count(session, target('w1'), 'reads')
  const rows = events(records).filter((row) => row.event === 'answer')
  assert.deepEqual(
    rows.map((row) => [row.target?.windowId, 'answer' in row && row.answer, row.count]),
    [
      ['w2', 'deny', 1],
      ['w2', 'once', 1],
      ['w1', 'once', 3],
    ],
  )
  assert.equal(activity(records).length, 1, 'counts never join an event row')
})

test('the log keeps its newest rows within the row and day limits and counts what it drops', async (t) => {
  const { store, records, clock } = await fixture(t)
  store.updateSettings({ automation: { logRows: 10, logDays: 1 } })
  const session = records.start('agent', source.id)
  for (let index = 0; index < 14; index++) {
    clock.now += 6 * minute
    records.count(session, target(`w${index}`), 'reads')
  }
  // The start event and four activity rows went over the limit of ten.
  assert.equal(records.logRows().length, 10)
  assert.equal(records.dropped(), 5)
  clock.now += 2 * 86_400_000
  records.prune()
  assert.equal(records.logRows().length, 0)
  assert.equal(records.dropped(), 15)
  assert.equal(store.settings().automation.logRows, 10, 'a partial change keeps the other fields')
})

test('a takeover is exclusive, a kept window refuses it, and keeping one ends the takeover', async (t) => {
  const { records } = await fixture(t)
  const one = records.start('one', source.id),
    two = records.start('two', source.id)
  assert.equal(records.take(one, window('w1'), target('w1')), 'taken')
  assert.equal(records.take(one, window('w1'), target('w1')), 'taken', 'again is no change')
  const held = records.take(two, window('w1'), target('w1'))
  assert.equal(typeof held === 'object' && held.name, 'one')
  assert.equal(
    records.release(window('w1'), 'release', two.id),
    false,
    'only its holder releases it',
  )
  records.grant(one.id, window('w1'), 'take')
  assert.equal(records.setExclusive(window('w1'), true), true)
  assert.equal(records.takeover(window('w1')), undefined)
  assert.equal(records.granted(one.id, window('w1'), 'take'), false, '收回 takes the grant back')
  assert.equal(records.take(one, window('w1'), target('w1')), 'exclusive')
  records.setExclusive(window('w1'), false)
  assert.equal(records.take(two, window('w1'), target('w1')), 'taken')
})

test('grants last for the session; a take grant also reads', async (t) => {
  const { records } = await fixture(t)
  const session = records.start('agent', source.id)
  records.grant(session.id, window('w1'), 'take')
  records.grant(session.id, window('w2'), 'read')
  assert.equal(records.granted(session.id, window('w1'), 'read'), true)
  assert.equal(records.granted(session.id, window('w2'), 'take'), false)
  assert.equal(records.revokeGrant(session.id, window('w1'), 'take'), true)
  assert.equal(records.granted(session.id, window('w1'), 'read'), false)
  records.end((item) => item.id === session.id, 'end')
  assert.deepEqual(records.grants(session.id), [], 'grants end with their session')
})

test('closing a window ends the sessions it started and every takeover, grant and mark on it', async (t) => {
  const { store, records } = await fixture(t)
  const started = store.automation.start('from w1', source.id, 'w1'),
    other = store.automation.start('from w2', source.id, 'w2')
  store.automation.take(other, window('w1'), target('w1'))
  store.automation.grant(other.id, window('w1'), 'read')
  store.automation.setExclusive(window('w3'), true)
  store.removeWindowReferences(source, ['w1', 'w3'])
  assert.equal(records.session(started.id), undefined)
  assert.ok(records.session(other.id))
  assert.equal(records.takeover(window('w1')), undefined)
  assert.equal(records.granted(other.id, window('w1'), 'read'), false)
  assert.equal(records.exclusive(window('w3')), false)
  const ended = events(records).find((row) => row.event === 'end')
  assert.equal(ended && 'reason' in ended && ended.reason, 'terminal')
  store.remove('source', source.id)
  assert.deepEqual(records.sessions(), [], 'a removed connection ends every session from it')
})
