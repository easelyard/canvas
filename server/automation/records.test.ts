import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutomationRecords, sessionName } from './records.ts'
import { sessionPage, sessionView } from './views.ts'
import type { Connection, Runtime } from '../model.ts'
import { Store } from '../state.ts'
import { currentSequence } from '../sequence.ts'
import type { AutomationActivityRow, AutomationEventRow } from '../../shared/automation.ts'
import { testRuntimeId, testConnectionId } from '../test-ids.ts'

const minute = 60_000
const connection: Connection = { id: testConnectionId(), name: 'Alpha', transport: 'local' }
const runtime: Runtime = {
  id: testRuntimeId(),
  connectionId: connection.id,
  name: 'Core',
  runtime: 'hc',
}
const window = (terminalId: string) => ({ terminalId })
const target = (terminalId: string) => ({
  ...window(terminalId),
  connection: 'Alpha',
  window: terminalId,
})

const start = (
  records: AutomationRecords,
  name: string,
  connectionId: string,
  terminalId: string | undefined,
  pane: string,
) => records.start(name, connectionId, terminalId ? runtime.id : undefined, terminalId, pane)

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'canvas-automation-records-'))
  const store = new Store(join(root, 'canvas.db'))
  store.saveConnection(connection)
  store.saveRuntime(runtime)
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
  sessionPage(records, { size: 100 })
    .items.flatMap((session) => records.log.timeline(session.id))
    .sort((a, b) => b.to - a.to || b.id - a.id)
const activity = (records: AutomationRecords) =>
  logRows(records).filter((row): row is AutomationActivityRow => row.kind === 'activity')
const events = (records: AutomationRecords) =>
  logRows(records).filter((row): row is AutomationEventRow => row.kind === 'event')

test('a session whose end fails half way still runs, and can end later', async (t) => {
  const { store, records } = await fixture(t)
  const session = start(records, 'Agent', connection.id, undefined, '')
  const end = () => records.end((item) => item.id === session.id, 'end')
  store.db.exec(
    "CREATE TRIGGER fail BEFORE DELETE ON automation_sessions BEGIN SELECT RAISE(ABORT, 'full'); END",
  )
  assert.throws(end, /full/)
  assert.equal(records.endedBecause(session.id), undefined)
  store.db.exec('DROP TRIGGER fail')
  assert.equal(end(), true)
  assert.equal(records.endedBecause(session.id), 'end')
})

test('activity rows gather a session’s reads and writes per terminal: 5 minutes quiet or 1 hour ends one', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, 'origin', 'origin-pane')
  records.log.count(session.id, target('w1'), 'reads')
  clock.now += 4 * minute
  records.log.count(session.id, target('w1'), 'writes')
  records.log.count(session.id, target('w2'), 'reads')
  assert.equal(activity(records).length, 1)
  assert.deepEqual(
    activity(records)[0]!.terminals.map(({ terminalId, reads, writes }) => [
      terminalId,
      reads,
      writes,
    ]),
    [
      ['w1', 1, 1],
      ['w2', 1, 0],
    ],
  )
  // A gap of more than five minutes starts a row.
  clock.now += 5 * minute + 1
  records.log.count(session.id, target('w1'), 'reads')
  assert.equal(activity(records).length, 2)
  // A steady stream still ends its row after an hour.
  for (let elapsed = 0; elapsed < 61; elapsed += 4) {
    clock.now += 4 * minute
    records.log.count(session.id, target('w1'), 'reads')
  }
  assert.equal(activity(records).length, 3)
  const [latest, full] = activity(records)
  assert.ok(full!.to - full!.from < 60 * minute)
  assert.ok(latest!.from > full!.to)
})

test('repeated authorization events merge into one row with a count, apart from the activity', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  for (let index = 0; index < 3; index++) {
    records.log.event(session.id, target('w1'), { event: 'answer', access: 'read', answer: 'once' })
    clock.now += minute
  }
  records.log.event(session.id, target('w2'), { event: 'answer', access: 'read', answer: 'once' })
  records.log.event(session.id, target('w2'), { event: 'answer', access: 'read', answer: 'deny' })
  records.log.count(session.id, target('w1'), 'reads')
  const rows = events(records).filter((row) => row.event === 'answer')
  assert.deepEqual(
    rows.map((row) => [row.target?.terminalId, 'answer' in row && row.answer, row.count]),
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
    records.log.count(session.id, target(`w${index}`), 'reads')
  }
  // The start event and four activity rows went over the limit of ten.
  assert.equal(logRows(records).length, 10)
  clock.now += 2 * 86_400_000
  records.log.prune()
  assert.equal(logRows(records).length, 0)
  assert.ok(records.session(session.id), 'a session that runs stays, whatever its rows')
  assert.equal(store.settings().automation.logRows, 10, 'a partial change keeps the other fields')
})

test('a takeover is exclusive, a kept window refuses it, and keeping one ends the takeover', async (t) => {
  const { records } = await fixture(t)
  const one = start(records, 'one', connection.id, 'o1', 'o1-pane'),
    two = start(records, 'two', connection.id, 'o2', 'o2-pane')
  records.take(one, target('w1'))
  records.take(one, target('w1'))
  assert.throws(() => records.take(two, target('w1')), /held by someone else/)
  assert.equal(records.takeover(window('w1'))?.name, 'one')
  assert.deepEqual(records.summary().takeovers, [{ terminalId: 'w1' }])
  assert.equal(
    records.release(window('w1'), 'release', two.id),
    false,
    'only its holder releases it',
  )
  records.grant(one.id, target('w1'), 'take')
  assert.equal(records.setExclusive(window('w1'), true), true)
  assert.equal(records.takeover(window('w1')), undefined)
  assert.deepEqual(records.summary().takeovers, [])
  assert.equal(records.granted(one.id, window('w1'), 'take'), false, '收回 takes the grant back')
  assert.throws(() => records.take(one, target('w1')), /held by someone else/)
  records.setExclusive(window('w1'), false)
  records.take(two, target('w1'))
  assert.equal(records.takeover(window('w1'))?.name, 'two')
})

test('grants last for the session; a take grant also reads', async (t) => {
  const { records } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  records.grant(session.id, target('w1'), 'take')
  records.grant(session.id, target('w2'), 'read')
  assert.equal(records.granted(session.id, window('w1'), 'read'), true)
  assert.equal(records.granted(session.id, window('w2'), 'take'), false)
  records.setGrant(session.id, target('w1'), null)
  assert.equal(records.granted(session.id, window('w1'), 'read'), false)
  records.end((item) => item.id === session.id, 'end')
  assert.deepEqual(records.grants(session.id), [], 'grants end with their session')
})

test('losing a runtime ends takeovers but keeps configured grants', async (t) => {
  const { store, records } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  const terminalId = store.directory.register(runtime.id, 'space', 'w1', 'build')
  records.grant(session.id, target(terminalId), 'take')
  records.take(session, target(terminalId))
  records.loseRuntime(runtime.id)
  assert.equal(records.takeover(window(terminalId)), undefined)
  assert.equal(records.granted(session.id, window(terminalId), 'take'), true)
})

test('closing a window ends the sessions it started and every takeover, grant and mark on it', async (t) => {
  const { store, records } = await fixture(t)
  const started = store.automation.start('from w1', connection.id, runtime.id, 'w1', 'w1-pane'),
    other = store.automation.start('from w2', connection.id, runtime.id, 'w2', 'w2-pane')
  store.automation.take(other, target('w1'))
  store.automation.grant(other.id, target('w1'), 'read')
  store.automation.grant(other.id, target('w2'), 'read')
  store.automation.setExclusive(window('w3'), true)
  store.automation.setExclusive(window('w4'), true)
  store.automation.removeWindows(runtime.id, new Set(['w1', 'w3']))
  assert.equal(records.session(started.id), undefined)
  assert.ok(records.session(other.id))
  assert.equal(records.takeover(window('w1')), undefined)
  assert.deepEqual(
    records.grants(other.id).map((grant) => grant.terminalId),
    ['w2'],
  )
  assert.equal(records.exclusive(window('w3')), false)
  assert.equal(records.exclusive(window('w4')), true, 'only a closed window loses its mark')
  const released = events(records).find((row) => row.event === 'release')
  assert.deepEqual(released?.target, target('w1'), 'the log keeps the names it had')
  const ended = events(records).find((row) => row.event === 'end')
  assert.equal(ended && 'reason' in ended && ended.reason, 'terminal')
  store.removeConnection(connection.id)
  assert.equal(records.endedBecause(other.id), 'connection')
  assert.deepEqual(records.sessions(), [], 'a removed connection ends every session from it')
})

test('a connection pointed elsewhere keeps nothing of its sessions or windows', async (t) => {
  const { store, records } = await fixture(t)
  const session = store.automation.start('agent', connection.id, undefined, undefined, '')
  const terminalId = store.directory.register(runtime.id, 'space', 'w1', 'w1')
  store.automation.setExclusive(window(terminalId), true)
  store.saveConnection({ ...connection, name: 'Renamed' })
  assert.ok(records.session(session.id), 'a new name is the same connection')
  store.saveConnection({ ...connection, transport: 'ssh', target: 'elsewhere' })
  assert.equal(records.endedBecause(session.id), 'changed')
  assert.equal(records.exclusive(window(terminalId)), false)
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
      { runtimeId: runtime.id },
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
  assert.equal(records.observe({ runtimeId: runtime.id }, listed(), read), false)
  assert.ok(records.session(session.id))
  assert.ok(records.takeover(window('fresher')))
  assert.equal(records.granted(session.id, window('fresher'), 'read'), true)
  // Eight hours ahead, as after a host slept: a listing read after them still speaks of them.
  clock.now += 9 * 3_600_000
  const later = start(records, 'later', connection.id, 'later', 'later-pane')
  assert.equal(records.observe({ runtimeId: runtime.id }, listed(), currentSequence()), true)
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
  assert.equal(records.observe({ runtimeId: runtime.id }, listed(), currentSequence()), false)
  new AutomationRecords(store)
  assert.ok(currentSequence() >= far)
  assert.equal(records.observe({ runtimeId: runtime.id }, listed(), currentSequence()), true)
  assert.equal(records.session(session.id), undefined)
})

test('an ended session stays on the page while its timeline keeps a row, and goes with its last', async (t) => {
  const { store, records, clock } = await fixture(t)
  store.updateSettings({ automation: { logRows: 10, logDays: 1 } })
  const ended = start(records, 'ended', connection.id, 'origin', 'origin-pane')
  clock.now += minute
  records.end((session) => session.id === ended.id, 'end')
  const view = sessionView(records, ended.id)
  assert.deepEqual(view?.ended, { at: clock.now, reason: 'end' })
  assert.deepEqual(
    view?.timeline.flatMap((dot) => dot.rows).map((row) => row.kind === 'event' && row.event),
    ['end', 'start'],
  )
  // A busy session pushes its rows out: the ended one goes with its last row, the busy one stays.
  const busy = start(records, 'busy', connection.id, undefined, '')
  for (let index = 0; index < 12; index++) {
    clock.now += 6 * minute
    records.log.count(busy.id, target(`w${index}`), 'reads')
  }
  assert.equal(sessionView(records, ended.id), undefined)
  assert.equal(records.endedBecause(ended.id), undefined)
  assert.ok(sessionView(records, busy.id))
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
    sessionPage(records, { size: 1, page: number }).items.map((item) => item.name)
  // Live state never pages: b and d run on every page, above that page's ended session.
  assert.deepEqual(page(1), ['d', 'b', 'c'])
  assert.deepEqual(page(2), ['d', 'b', 'a'])
  // The pager counts the ended sessions alone.
  assert.equal(sessionPage(records, { size: 1 }).total, 2)
  // More running sessions than a page holds still all show.
  for (const name of ['e', 'f']) {
    clock.now += minute
    start(records, name, connection.id, undefined, '')
  }
  assert.deepEqual(page(2), ['f', 'e', 'd', 'b', 'a'])
  assert.equal(sessionPage(records, { size: 1 }).total, 2)
})

test('a card shows a session’s three newest windows, and what it read and wrote in the last hour', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  records.log.count(session.id, target('w1'), 'reads')
  records.log.count(session.id, target('w1'), 'writes')
  records.take(session, target('w1'))
  records.release(window('w1'), 'release', session.id)
  // A burst inside one quiet window is one dot, however many rows it wrote.
  assert.equal(sessionView(records, session.id)!.timeline.length, 1)
  for (let step = 0; step < 3; step++) {
    clock.now += 10 * minute
    records.log.count(session.id, target(`w${step + 2}`), 'reads')
  }
  const [card] = sessionPage(records, { size: 10 }).items
  assert.equal(card!.timeline.length, 3)
  assert.deepEqual(card!.recent, { reads: 4, writes: 1 })
  assert.equal(sessionView(records, session.id)!.timeline.length, 4)
  clock.now += 2 * 60 * minute
  assert.deepEqual(sessionView(records, session.id)!.recent, { reads: 0, writes: 0 })
})

test('events that alternate still share one window, and terminals carry what the session did there', async (t) => {
  const { records, clock } = await fixture(t)
  const session = start(records, 'agent', connection.id, undefined, '')
  const w1 = target('w1')
  records.log.event(session.id, w1, { event: 'preset', preset: 'view' })
  clock.now += minute
  records.log.event(session.id, w1, { event: 'preset', preset: 'assist' })
  clock.now += minute
  records.log.event(session.id, w1, { event: 'preset', preset: 'view' })
  clock.now += minute
  records.log.count(session.id, w1, 'reads')
  const view = sessionView(records, session.id)!
  // The three preset changes and the read are within the quiet window: one dot, four rows.
  assert.equal(view.timeline.length, 1)
  assert.equal(view.timeline[0]!.rows.length, 4)
  const terminal = view.terminals.find((item) => item.terminalId === 'w1')!
  assert.equal(terminal.reads, 1)
  assert.equal(terminal.writes, 0)
  assert.equal(terminal.access, null, 'a preset change is no grant')
})

test('a session is at work while it holds a terminal, is busy, or within a minute of a request', async (t) => {
  const { store, records, clock } = await fixture(t)
  const busy = new Set<string>()
  records.live = { ...records.live, busy: (id) => busy.has(id) }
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
  const revision = store.revision
  records.active(session)
  assert.ok(store.revision > revision, 'browsers hear the session wake up')
  assert.equal(state(), 'active', 'a request a moment ago')
  clock.now += minute
  assert.equal(state(), 'idle')
})

test('reusing a native tab ID never merges terminal activity or transfers access', async (t) => {
  const { store } = await fixture(t)
  const records = store.automation
  const agent = start(records, 'agent', connection.id, undefined, '')
  const first = store.directory.register(runtime.id, 'space', 'one', 'first')
  records.log.count(agent.id, target(first), 'reads')
  records.grant(agent.id, target(first), 'take')
  store.directory.remove(first)
  const next = store.directory.register(runtime.id, 'space', 'one', 'new')
  records.log.count(agent.id, target(next), 'writes')
  assert.notEqual(first, next)
  assert.deepEqual(records.grants(agent.id), [])
  const view = sessionView(records, agent.id)!
  assert.deepEqual(
    view.terminals.map((t) => [t.terminalId, t.reads, t.writes]).sort(),
    [
      [first, 1, 0],
      [next, 0, 1],
    ].sort(),
  )
})

test('history is forgotten with its timeline, one session or all; what runs and other history stay', async (t) => {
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
  assert.equal(sessionView(records, first.id), undefined)
  assert.equal(records.endedBecause(first.id), undefined)
  assert.deepEqual(records.log.timeline(first.id), [])
  // The other history session and the running one keep everything they did.
  assert.deepEqual(
    records.log.timeline(second.id).map((row) => row.kind === 'event' && row.event),
    ['end', 'start'],
  )
  assert.deepEqual(
    records.log.timeline(running.id).map((row) => row.kind === 'event' && row.event),
    ['start'],
  )
  assert.equal(records.forget(first.id), false, 'already gone')
  assert.equal(records.forgetHistory(), 1)
  assert.deepEqual(records.log.timeline(second.id), [])
  assert.deepEqual(
    sessionPage(records, { size: 10 }).items.map((session) => session.id),
    [running.id],
  )
  assert.equal(records.log.timeline(running.id).length, 1)
})

test('decision precedence: per-terminal deny blocks take grants, per-terminal grant overrides global deny', async (t) => {
  const { store, records } = await fixture(t)
  const terminalId = store.directory.register(runtime.id, 'space', 'w1', 'build')
  const session = start(records, 'agent', connection.id, undefined, '')
  // Global deny on terminals.read is overridden by a per-terminal read grant.
  records.setRule(session.id, 'terminals.read', '', 'deny')
  assert.equal(records.decision(session, 'terminals.read', terminalId), 'deny')
  records.grant(session.id, target(terminalId), 'read')
  assert.equal(records.decision(session, 'terminals.read', terminalId), 'allow')
  // An exact per-terminal deny on terminals.read blocks both read and take, even with a take grant.
  records.grant(session.id, target(terminalId), 'take')
  assert.equal(records.decision(session, 'terminals.take', terminalId), 'allow')
  records.setRule(session.id, 'terminals.read', terminalId, 'deny')
  assert.equal(records.decision(session, 'terminals.read', terminalId), 'deny')
  assert.equal(records.decision(session, 'terminals.take', terminalId), 'deny')
})

test('setTerminalAccess publishes atomically and ignores global rules when clearing', async (t) => {
  const { store, records } = await fixture(t)
  const terminalId = store.directory.register(runtime.id, 'space', 'w1', 'build')
  const session = start(records, 'agent', connection.id, undefined, '')
  records.setRule(session.id, 'terminals.read', '', 'deny')
  records.setRule(session.id, 'terminals.take', '', 'deny')
  let changes = 0
  store.on('change', () => void changes++)
  assert.equal(records.setTerminalAccess(session.id, target(terminalId), 'take'), true)
  assert.equal(changes, 1, 'single atomic publish for grant + rules')
  assert.equal(records.granted(session.id, window(terminalId), 'take'), true)
  const resets = () =>
    events(records).filter(
      (row) => row.event === 'operation' && row.objectId === terminalId && row.result === 'reset',
    )
  assert.deepEqual(resets(), [], 'global rule does not trigger spurious reset log')
  changes = 0
  assert.equal(records.setTerminalAccess(session.id, target(terminalId), 'deny'), true)
  assert.equal(changes, 1, 'single atomic publish when revoking grant and adding deny rules')
  assert.equal(records.granted(session.id, window(terminalId), 'take'), false)
  assert.equal(records.exactRule(session.id, 'terminals.read', terminalId), 'deny')
  assert.equal(records.exactRule(session.id, 'terminals.take', terminalId), 'deny')
})
