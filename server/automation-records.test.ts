import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutomationRecords, sessionName } from './automation-records.ts'
import { Store, type Connection, type Runtime } from './state.ts'
import { currentSequence } from './sequence.ts'
import { idPattern } from '../shared/ids.ts'
import type { AutomationActivityRow, AutomationEventRow } from '../shared/automation.ts'
import { testRuntimeId, testConnectionId } from './test-ids.ts'

const minute = 60_000
const connection: Connection = { id: testConnectionId(), name: 'Alpha', transport: 'local' }
const runtime: Runtime = {
  id: testRuntimeId(),
  connectionId: connection.id,
  name: 'Core',
  runtime: 'hc',
}
const window = (windowId: string) => ({ runtimeId: runtime.id, windowId })
const target = (windowId: string) => ({
  ...window(windowId),
  connection: 'Alpha',
  window: windowId,
})

const start = (
  records: AutomationRecords,
  name: string,
  connectionId: string,
  windowId: string | undefined,
  pane: string,
) => records.start(name, connectionId, windowId ? runtime.id : undefined, windowId, pane)

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-automation-records-'))
  const store = new Store(join(root, 'canvas.db'))
  store.put('connection', connection)
  store.put('runtime', runtime)
  t.after(async () => {
    store.close()
    await rm(root, { recursive: true, force: true })
  })
  const clock = { now: 1_000_000 }
  const records = new AutomationRecords(store, () => clock.now)
  return { store, records, clock }
}
/** A listing of these windows, each with its one pane, `<window>-pane`. */
const listed = (...windows: string[]) => ({
  windows: new Set(windows),
  panes: new Set(windows.map((id) => `${id}-pane`)),
})
/** Every session's timeline together, newest first. */
const logRows = (records: AutomationRecords) =>
  records
    .sessionPage({ size: 100 })
    .items.flatMap((session) => records.timeline(session.id))
    .sort((a, b) => b.to - a.to || b.id - a.id)
const activity = (records: AutomationRecords) =>
  logRows(records).filter((row): row is AutomationActivityRow => row.kind === 'activity')
const events = (records: AutomationRecords) =>
  logRows(records).filter((row): row is AutomationEventRow => row.kind === 'event')

test('activity rows gather a session’s reads and writes per terminal: 5 minutes quiet or 1 hour ends one', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, 'origin', 'origin-pane')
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
    'runtimeId',
    'window',
    'windowId',
    'writes',
  ])
})

test('repeated authorization events merge into one row with a count, apart from the activity', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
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

test('the log keeps its newest rows within the row and day limits', async (t) => {
  const { store, records, clock } = await fixture(t)
  store.updateSettings({ automation: { logRows: 10, logDays: 1 } })
  const session = start(records, 'agent', connection.id, undefined, '')
  for (let index = 0; index < 14; index++) {
    clock.now += 6 * minute
    records.count(session, target(`w${index}`), 'reads')
  }
  // The start event and four activity rows went over the limit of ten.
  assert.equal(logRows(records).length, 10)
  clock.now += 2 * 86_400_000
  records.prune()
  assert.equal(logRows(records).length, 0)
  assert.ok(records.session(session.id), 'a session that runs stays, whatever its rows')
  assert.equal(store.settings().automation.logRows, 10, 'a partial change keeps the other fields')
})

test('a takeover is exclusive, a kept window refuses it, and keeping one ends the takeover', async (t) => {
  const { records } = await fixture(t)
  const one = start(records, 'one', connection.id, 'o1', 'o1-pane'),
    two = start(records, 'two', connection.id, 'o2', 'o2-pane')
  assert.equal(records.take(one, target('w1')), 'taken')
  assert.equal(records.take(one, target('w1')), 'taken', 'again is no change')
  const held = records.take(two, target('w1'))
  assert.equal(typeof held === 'object' && held.name, 'one')
  assert.equal(
    records.release(window('w1'), 'release', two.id),
    false,
    'only its holder releases it',
  )
  records.grant(one.id, target('w1'), 'take')
  assert.equal(records.setExclusive(window('w1'), true), true)
  assert.equal(records.takeover(window('w1')), undefined)
  assert.equal(records.granted(one.id, window('w1'), 'take'), false, '收回 takes the grant back')
  assert.equal(records.take(one, target('w1')), 'exclusive')
  records.setExclusive(window('w1'), false)
  assert.equal(records.take(two, target('w1')), 'taken')
})

test('grants last for the session; a take grant also reads', async (t) => {
  const { records } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  records.grant(session.id, target('w1'), 'take')
  records.grant(session.id, target('w2'), 'read')
  assert.equal(records.granted(session.id, window('w1'), 'read'), true)
  assert.equal(records.granted(session.id, window('w2'), 'take'), false)
  assert.equal(records.revokeGrant(session.id, window('w1'), 'take'), true)
  assert.equal(records.granted(session.id, window('w1'), 'read'), false)
  records.end((item) => item.id === session.id, 'end')
  assert.deepEqual(records.grants(session.id), [], 'grants end with their session')
})

test('closing a window ends the sessions it started and every takeover, grant and mark on it', async (t) => {
  const { store, records } = await fixture(t)
  const started = store.automation.start('from w1', connection.id, runtime.id, 'w1', 'w1-pane'),
    other = store.automation.start('from w2', connection.id, runtime.id, 'w2', 'w2-pane')
  store.automation.take(other, target('w1'))
  store.automation.grant(other.id, target('w1'), 'read')
  store.automation.setExclusive(window('w3'), true)
  store.removeWindowReferences(store.requireRuntime(runtime.id).runtime, ['w1', 'w3'])
  assert.equal(records.session(started.id), undefined)
  assert.ok(records.session(other.id))
  assert.equal(records.takeover(window('w1')), undefined)
  assert.equal(records.granted(other.id, window('w1'), 'read'), false)
  assert.equal(records.exclusive(window('w3')), false)
  const ended = events(records).find((row) => row.event === 'end')
  assert.equal(ended && 'reason' in ended && ended.reason, 'terminal')
  store.remove('connection', connection.id)
  assert.equal(records.endedBecause(other.id), 'connection')
  assert.deepEqual(records.sessions(), [], 'a removed connection ends every session from it')
})

test('a session repeating itself fills one row per event and terminal, whatever came between', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  records.take(session, target('w1'))
  for (let index = 0; index < 5; index++) {
    clock.now += 1000
    records.release(window('w1'), 'release', session.id)
    records.take(session, target('w1'))
  }
  assert.deepEqual(Object.fromEntries(events(records).map((row) => [row.event, row.count])), {
    take: 6,
    release: 5,
    start: 1,
  })
  assert.equal(events(records).length, 3)
})

test('what a connection lists replaces what automation knew of its windows', async (t) => {
  // These records are written through the store's own, on the real clock.
  const { store, records } = await fixture(t)
  const session = store.automation.start(
      'agent',
      connection.id,
      runtime.id,
      'gone-origin',
      'gone-origin-pane',
    ),
    other = store.automation.start('other', connection.id, runtime.id, 'kept', 'kept-pane')
  store.automation.take(other, target('gone'))
  store.automation.grant(other.id, target('gone'), 'read')
  store.automation.grant(other.id, target('kept'), 'read')
  store.automation.setExclusive(window('gone-too'), true)
  assert.equal(records.observe(window('w1'), listed('kept'), currentSequence()), true)
  assert.equal(records.session(session.id), undefined, 'its terminal is gone')
  assert.equal(records.takeover(window('gone')), undefined)
  assert.deepEqual(
    records.grants(other.id).map((grant) => grant.windowId),
    ['kept'],
    'a window id given again names another window',
  )
  assert.equal(records.exclusive(window('gone-too')), true, 'a person’s mark ends only by them')
  const released = events(records).find((row) => row.event === 'release')
  assert.deepEqual(released?.target, target('gone'), 'the log keeps the names it had')
  assert.equal(records.observe(window('w1'), listed('kept'), currentSequence()), false)
})

test('a connection pointed elsewhere keeps nothing of its sessions or windows', async (t) => {
  const { store, records } = await fixture(t)
  const session = store.automation.start('agent', connection.id, undefined, undefined, '')
  store.automation.setExclusive(window('w1'), true)
  store.put('connection', { ...connection, name: 'Renamed' })
  assert.ok(records.session(session.id), 'a new name is the same connection')
  store.put('connection', { ...connection, transport: 'ssh', target: 'elsewhere' })
  assert.equal(records.endedBecause(session.id), 'changed')
  assert.equal(records.exclusive(window('w1')), false)
})

test('a session ends with its pane, while the window and its other panes stay', async (t) => {
  const { records } = await fixture(t)
  const closing = records.start('one', connection.id, runtime.id, 'shared', 'first-pane'),
    staying = records.start('two', connection.id, runtime.id, 'shared', 'second-pane'),
    outside = start(records, 'three', connection.id, undefined, '')
  records.take(closing, target('build'))
  const read = currentSequence()
  assert.equal(
    records.observe(
      window('shared'),
      { windows: new Set(['shared', 'build']), panes: new Set(['second-pane', 'build-pane']) },
      read,
    ),
    true,
  )
  assert.equal(records.session(closing.id), undefined)
  assert.equal(records.endedBecause(closing.id), 'terminal')
  assert.equal(records.takeover(window('build')), undefined, 'its takeover ends with it')
  assert.ok(records.session(staying.id))
  assert.ok(records.session(outside.id), 'outside any pane, no pane can close')
})

test('a new boot of a terminal server leaves nothing of the old one, not even a person’s mark', async (t) => {
  const { records } = await fixture(t)
  const booted = (boot: string) => ({ ...listed('origin', 'build', 'docs'), boot })
  records.observe(window('origin'), booted('first'), currentSequence())
  const stale = currentSequence()
  const session = start(records, 'agent', connection.id, 'origin', 'origin-pane'),
    outside = start(records, 'loose', connection.id, undefined, '')
  records.take(session, target('build'))
  records.grant(outside.id, target('docs'), 'read')
  records.setExclusive(window('docs'), true)
  assert.equal(records.observe(window('origin'), booted('first'), currentSequence()), false)
  assert.equal(records.observe(window('origin'), booted('second'), currentSequence()), true)
  assert.equal(records.endedBecause(session.id), 'terminal')
  assert.equal(records.takeover(window('build')), undefined)
  assert.deepEqual(records.grants(outside.id), [])
  assert.equal(records.exclusive(window('docs')), false)
  assert.ok(records.session(outside.id), 'a session outside any pane is of no boot')
  // A listing read before the new boot was seen still names the old one: it changes nothing,
  // not even what the new boot's windows were given before that listing was read.
  const kept = start(records, 'kept', connection.id, 'origin', 'origin-pane')
  assert.equal(records.observe(window('origin'), booted('first'), stale), false)
  assert.ok(records.session(kept.id))
  assert.equal(records.observe(window('origin'), booted('second'), currentSequence()), false)
})

test('a session name can neither break a line nor reorder the text around it', () => {
  assert.equal(sessionName('ops\u202ekcatta\u202c\nbot', 'x'), 'ops kcatta  bot')
  assert.equal(sessionName('\u200b \u2066', 'Alpha › agent'), 'Alpha › agent')
  // Nor close the quotes a prompt puts around it, to say something the prompt does not.
  assert.equal(sessionName('bot” asks nothing; “ok', 'x'), 'bot  asks nothing;  ok')
  assert.equal(sessionName('a「b」"c"', 'x'), 'a b  c')
})

test('a listing read before a window or a session began leaves them alone, whatever the clocks say', async (t) => {
  const { records, clock } = await fixture(t)
  const read = currentSequence()
  // The records' clock stepped back an hour: a listing still knows they came after it.
  clock.now -= 3_600_000
  const session = start(records, 'new', connection.id, 'fresh', 'fresh-pane')
  records.grant(session.id, target('fresher'), 'read')
  records.take(session, target('fresher'))
  assert.equal(records.observe(window('fresher'), listed(), read), false)
  assert.ok(records.session(session.id))
  assert.ok(records.takeover(window('fresher')))
  assert.equal(records.granted(session.id, window('fresher'), 'read'), true)
  // Eight hours ahead, as after a host slept: a listing read after them still speaks of them.
  clock.now += 9 * 3_600_000
  const later = start(records, 'later', connection.id, 'later', 'later-pane')
  assert.equal(records.observe(window('fresher'), listed(), currentSequence()), true)
  assert.equal(records.session(session.id), undefined)
  assert.equal(records.session(later.id), undefined)
  assert.equal(records.takeover(window('fresher')), undefined)
})

test('a new server counts on from the records it keeps, so they are older than its listings', async (t) => {
  const { store, records } = await fixture(t)
  const session = start(records, 'kept', connection.id, 'kept', 'kept-pane')
  // As a server before a restart had counted further than this one has.
  const far = currentSequence() + 1000
  store.db.prepare('UPDATE automation_sessions SET seq=? WHERE id=?').run(far, session.id)
  assert.equal(records.observe(window('kept'), listed(), currentSequence()), false)
  new AutomationRecords(store)
  assert.ok(currentSequence() >= far)
  assert.equal(records.observe(window('kept'), listed(), currentSequence()), true)
  assert.equal(records.session(session.id), undefined)
})

test('sessions of one connection run side by side, from one pane or none, each by its own id', async (t) => {
  const { records } = await fixture(t)
  const one = start(records, 'one', connection.id, 'origin', 'origin-pane'),
    two = start(records, 'two', connection.id, 'origin', 'origin-pane'),
    loose = start(records, 'loose', connection.id, undefined, '')
  for (const session of [one, two, loose]) assert.match(session.id, idPattern('session'))
  assert.equal(new Set([one.id, two.id, loose.id]).size, 3)
  assert.deepEqual(
    records.sessionsOf(connection.id).map((session) => session.name),
    ['one', 'two', 'loose'],
    'starting in a pane ends nothing',
  )
  records.end((session) => session.id === one.id, 'revoked')
  assert.equal(records.endedBecause(one.id), 'revoked')
  assert.equal(records.endedBecause(two.id), undefined)
  assert.ok(records.session(two.id))
})

test('an ended session stays on the page while its timeline keeps a row, and goes with its last', async (t) => {
  const { store, records, clock } = await fixture(t)
  store.updateSettings({ automation: { logRows: 10, logDays: 1 } })
  const ended = start(records, 'ended', connection.id, 'origin', 'origin-pane')
  clock.now += minute
  records.end((session) => session.id === ended.id, 'end')
  const view = records.sessionView(ended.id)
  assert.deepEqual(view?.ended, { at: clock.now, reason: 'end' })
  assert.deepEqual(
    view?.timeline.flatMap((dot) => dot.rows).map((row) => row.kind === 'event' && row.event),
    ['end', 'start'],
  )
  // A busy session pushes its rows out: the ended one goes with its last row, the busy one stays.
  const busy = start(records, 'busy', connection.id, undefined, '')
  for (let index = 0; index < 12; index++) {
    clock.now += 6 * minute
    records.count(busy, target(`w${index}`), 'reads')
  }
  assert.equal(records.sessionView(ended.id), undefined)
  assert.equal(records.endedBecause(ended.id), undefined)
  assert.ok(records.sessionView(busy.id))
})

test('running sessions are all shown, and only ended ones are paged', async (t) => {
  const { records, clock } = await fixture(t)
  const names = ['a', 'b', 'c', 'd'].map((name) => {
    clock.now += minute
    return start(records, name, connection.id, undefined, '')
  })
  clock.now += minute
  records.end((session) => session.id === names[0]!.id, 'end')
  clock.now += minute
  records.end((session) => session.id === names[2]!.id, 'revoked')
  const page = (number: number) =>
    records.sessionPage({ size: 1, page: number }).items.map((item) => item.name)
  // Live state never pages: b and d run on every page, above that page's ended session.
  assert.deepEqual(page(1), ['d', 'b', 'c'])
  assert.deepEqual(page(2), ['d', 'b', 'a'])
  // The pager counts the ended sessions alone.
  assert.equal(records.sessionPage({ size: 1 }).total, 2)
  // More running sessions than a page holds still all show.
  for (const name of ['e', 'f']) {
    clock.now += minute
    start(records, name, connection.id, undefined, '')
  }
  assert.deepEqual(page(2), ['f', 'e', 'd', 'b', 'a'])
  assert.equal(records.sessionPage({ size: 1 }).total, 2)
})

test('a card shows a session’s three newest windows, and what it read and wrote in the last hour', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  records.count(session, target('w1'), 'reads')
  records.count(session, target('w1'), 'writes')
  records.take(session, target('w1'))
  records.release(window('w1'), 'release', session.id)
  // A burst inside one quiet window is one dot, however many rows it wrote.
  assert.equal(records.sessionView(session.id)!.timeline.length, 1)
  for (let step = 0; step < 3; step++) {
    clock.now += 10 * minute
    records.count(session, target(`w${step + 2}`), 'reads')
  }
  const [card] = records.sessionPage({ size: 10 }).items
  assert.equal(card!.timeline.length, 3)
  assert.deepEqual(card!.recent, { reads: 4, writes: 1 })
  assert.equal(records.sessionView(session.id)!.timeline.length, 4)
  clock.now += 2 * 60 * minute
  assert.deepEqual(records.sessionView(session.id)!.recent, { reads: 0, writes: 0 })
})

test('events that alternate still share one window, and terminals carry what the session did there', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  const w1 = target('w1')
  records.log(session, w1, { event: 'preset', preset: 'view' })
  clock.now += minute
  records.log(session, w1, { event: 'preset', preset: 'assist' })
  clock.now += minute
  records.log(session, w1, { event: 'preset', preset: 'view' })
  clock.now += minute
  records.count(session, w1, 'reads')
  const view = records.sessionView(session.id)!
  // The three preset changes and the read are within the quiet window: one dot, four rows.
  assert.equal(view.timeline.length, 1)
  assert.equal(view.timeline[0]!.rows.length, 4)
  const terminal = view.terminals.find((item) => item.windowId === 'w1')!
  assert.equal(terminal.reads, 1)
  assert.equal(terminal.writes, 0)
  assert.equal(terminal.access, null, 'a preset change is no grant')
})

test('a session is at work while it holds a terminal, is busy, or within a minute of a request', async (t) => {
  const { records, clock } = await fixture(t)
  const busy = new Set<string>()
  records.busy = (id) => busy.has(id)
  const session = start(records, 'agent', connection.id, undefined, '')
  const state = () => records.summary().sessions.find((item) => item.id === session.id)?.state
  assert.equal(state(), 'active', 'just started')
  clock.now += minute
  assert.equal(state(), 'idle')
  busy.add(session.id)
  assert.equal(state(), 'active', 'a request in flight')
  busy.delete(session.id)
  records.take(session, target('w1'))
  assert.equal(state(), 'active', 'holding a terminal')
  records.release(window('w1'), 'release', session.id)
  assert.equal(state(), 'idle')
  records.active(session)
  assert.equal(state(), 'active', 'a request a moment ago')
  clock.now += minute
  assert.equal(state(), 'idle')
})

test('a terminal id is issued once, retires with its window, and never names another', async (t) => {
  const { store, records } = await fixture(t)
  const booted = (boot: string, ...windows: string[]) => ({ ...listed(...windows), boot })
  records.observe(window('origin'), booted('first', 'origin', 'build'), currentSequence())
  const build = store.terminalId(runtime.id, 'build', 'first')
  assert.match(build, idPattern('terminal'))
  assert.equal(store.terminalId(runtime.id, 'build', 'first'), build, 'a window keeps its id')
  assert.deepEqual(store.terminal(build), { runtimeId: runtime.id, windowId: 'build' })
  assert.notEqual(store.terminalId(runtime.id, 'origin', 'first'), build)
  records.observe(window('origin'), { ...booted('first', 'origin'), readAt: 0 }, currentSequence())
  assert.ok(store.terminal(build), 'older reads cannot retire a newly issued id')
  // Closed: the id retires and names nothing.
  records.observe(window('origin'), booted('first', 'origin'), currentSequence())
  assert.equal(store.terminal(build), undefined)
  // A window opened with the same name is another: it gets another id.
  records.observe(window('origin'), booted('first', 'origin', 'build'), currentSequence())
  const again = store.terminalId(runtime.id, 'build', 'first')
  assert.notEqual(again, build)
  // A reboot retires every id, and the next window named the same gets a new one.
  records.observe(window('origin'), booted('second', 'origin', 'build'), currentSequence())
  assert.equal(store.terminal(again), undefined)
  assert.notEqual(store.terminalId(runtime.id, 'build', 'second'), again)
})

test('a retired id is forgotten with the record of what it did', async (t) => {
  const { records, store, clock } = await fixture(t)
  records.observe(window('gone'), listed('gone'), currentSequence())
  const id = store.terminalId(runtime.id, 'gone')
  records.observe(window('gone'), listed(), currentSequence())
  assert.equal(store.terminal(id), undefined, 'retired at once')
  const rows = () =>
    Number(store.db.prepare('SELECT count(*) AS n FROM automation_terminals').get()!.n)
  assert.equal(rows(), 1, 'kept for the log’s lifetime')
  clock.now += 8 * 86_400_000
  records.prune()
  assert.equal(rows(), 0)
})

test('a history session is forgotten with its timeline; what runs and other history stay', async (t) => {
  const { records, clock } = await fixture(t)
  const running = start(records, 'running', connection.id, undefined, '')
  const first = start(records, 'first', connection.id, 'origin', 'origin-pane')
  const second = start(records, 'second', connection.id, 'origin', 'origin-pane')
  clock.now += minute
  records.end((session) => session.id === first.id, 'end')
  records.end((session) => session.id === second.id, 'end')
  // A session that runs is not history: ending it is what the page offers instead.
  assert.equal(records.forget(running.id), false)
  assert.ok(records.session(running.id))
  assert.equal(records.forget(first.id), true)
  assert.equal(records.sessionView(first.id), undefined)
  assert.equal(records.endedBecause(first.id), undefined)
  assert.deepEqual(records.timeline(first.id), [])
  // The other history session and the running one keep everything they did.
  assert.deepEqual(
    records.timeline(second.id).map((row) => row.kind === 'event' && row.event),
    ['end', 'start'],
  )
  assert.deepEqual(
    records.timeline(running.id).map((row) => row.kind === 'event' && row.event),
    ['start'],
  )
  assert.equal(records.forget(first.id), false, 'already gone')
})

test('every history session is forgotten at once; what runs keeps its timeline', async (t) => {
  const { records, clock } = await fixture(t)
  const running = start(records, 'running', connection.id, undefined, '')
  const ended = ['a', 'b'].map((name) =>
    start(records, name, connection.id, 'origin', 'origin-pane'),
  )
  clock.now += minute
  for (const session of ended) records.end((item) => item.id === session.id, 'end')
  assert.equal(records.forgetHistory(), 2)
  for (const session of ended) {
    assert.equal(records.sessionView(session.id), undefined)
    assert.deepEqual(records.timeline(session.id), [])
  }
  assert.deepEqual(
    records.sessionPage({ size: 10 }).items.map((session) => session.id),
    [running.id],
  )
  assert.deepEqual(
    records.timeline(running.id).map((row) => row.kind === 'event' && row.event),
    ['start'],
  )
  assert.equal(records.forgetHistory(), 0, 'nothing left to forget')
})
