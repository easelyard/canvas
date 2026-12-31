import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { automationFixture, elsewhere, prompted, target } from './test-automation.ts'

test('a temporarily unavailable terminal can still be identified and released', async (t) => {
  const f = await automationFixture(t)
  const run = (...args: string[]) => f.run(args, null)
  const id = f.terminalId('build')
  const session = await f.start({ pane: null })
  await f.automation.setGrant(session, target(f, 'build'), 'take')
  await f.take('build', null)
  f.slow.listing = () => {
    throw new Error('offline')
  }
  const status = await run('status')
  assert.equal(status.code, 0, status.stderr)
  const { grants, takeovers } = JSON.parse(status.stdout).session
  assert.equal(grants[0].id, id)
  assert.deepEqual(takeovers, [{ id, name: 'build', path: 'Alpha/herdr/build', offline: true }])
  assert.equal((await run('terminals', 'release', takeovers[0].id)).code, 0)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
})

test('a quiet wait ends once the screen settles, and times out while it keeps changing', async (t) => {
  const f = await automationFixture(t)
  await f.run(['start'])
  const target = f.terminalId('build')
  // A wait reads by the session's rights like a read: a person's answer covers it, and the screen
  // it then follows is the terminal's own.
  const waiting = f.run(['terminals', 'wait', target, '--quiet', '0.05'])
  const [prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'session')
  const quiet = await waiting
  assert.equal(quiet.code, 0, quiet.stderr)
  assert.deepEqual(JSON.parse(quiet.stdout), { ended: true, reason: 'quiet' })
  // A screen that keeps changing never settles before the deadline.
  let ticks = 0
  f.slow.screen = () => `tick ${++ticks}`
  const changing = await f.run(['terminals', 'wait', target, '--quiet', '0.05', '--timeout', '0.3'])
  assert.equal(changing.code, 0, changing.stderr)
  assert.deepEqual(JSON.parse(changing.stdout), { ended: false, reason: 'timeout' })
  assert.ok(ticks > 1, 'it read the screen more than once')
})

test('a session ends with end, revoke, or its terminal; idle takeovers are released', async (t) => {
  const f = await automationFixture(t)
  let session = await f.start()
  assert.equal((await f.run(['end'])).code, 0)
  assert.equal(f.store.automation.session(session), undefined)
  assert.match((await f.run(['status'])).stderr, /it was ended/u)
  // A command that names no session is refused before it reaches Canvas: none is guessed.
  const unnamed = await f.run(['status'], 'origin-pane', {
    CANVAS_AUTOMATION_SESSION: '',
  })
  assert.equal(unnamed.code, 2)
  assert.match(unnamed.stderr, /--session ID/u)

  session = await f.start({ preset: 'unsafe' })
  await f.take('docs')
  assert.ok(f.automation.revoke(session))
  assert.equal(f.automation.locked(f.terminalId('docs')), false, 'its takeover ends with it')

  // The terminal that started it closes: listed no more, its session ends.
  session = await f.start()
  f.windows.splice(0, 1)
  const status = await f.run(['status', '--session', session], null)
  assert.match(status.stderr, /its terminal closed/u)
  assert.equal(f.store.automation.session(session), undefined)

  // A takeover idle past the setting is released by the sweep.
  session = await f.start({ preset: 'unsafe', pane: 'docs-pane' })
  await f.take('build', 'docs-pane')
  f.store.updateSettings({ automation: { takeoverIdleMinutes: 1 } })
  f.store.db.prepare('UPDATE automation_takeovers SET active_at=?').run(Date.now() - 61_000)
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  // So is a session idle past its own.
  f.store.db.prepare('UPDATE automation_sessions SET active_at=?').run(Date.now() - 25 * 3_600_000)
  f.automation.sweep()
  assert.equal(f.store.automation.session(session), undefined)
})

test('a request outside any pane names its session; another connection’s is refused', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ pane: null })
  assert.equal(f.store.automation.session(session)?.terminalId, undefined)
  f.automation.setPreset(session, 'view')
  const read = await f.read('docs', null, {
    CANVAS_AUTOMATION_SESSION: session,
  })
  assert.equal(read.code, 0, read.stderr)
  assert.deepEqual(f.calls.at(-1), { op: 'read', terminal: 'docs-pane', lines: undefined })
  // A session of another connection is not this connection's to use, whatever its preset.
  const { connection, runtime } = elsewhere(f)
  const foreign = f.store.automation.start('foreign', connection.id, runtime.id, undefined, '')
  f.automation.setPreset(foreign.id, 'unsafe')
  for (const id of [foreign.id, 'cvs_000000000000']) {
    const forged = await f.run(['terminals', 'read', '--session', id, f.terminalId('docs')])
    assert.equal(forged.code, 1)
    assert.match(forged.stderr, /^canvas: no such automation session on this connection/u)
  }
  const malformed = await f.run([
    'terminals',
    'read',
    '--session',
    randomUUID(),
    f.terminalId('docs'),
  ])
  assert.equal(malformed.code, 2)
  assert.match(malformed.stderr, /--session is not a session ID/u)
  const missing = await f.run(['terminals', 'read', 'cvt_000000000000'], null, {
    CANVAS_AUTOMATION_SESSION: session,
  })
  assert.match(missing.stderr, /terminal not found/u)
})

test('a prompt says where its session started, which its own name cannot change', async (t) => {
  const f = await automationFixture(t)
  await f.run(['start', '--name', 'agent‮ (Alpha/docs)\nfake'], 'docs-pane')
  const reading = f.read('build', 'docs-pane')
  const [prompt] = await prompted(f)
  assert.equal(prompt!.name, 'agent  (Alpha/docs) fake')
  assert.deepEqual(prompt!.origin, {
    runtimeId: f.runtime.id,
    connectionId: f.connection.id,
    terminalId: f.terminalId('docs'),
  })
  f.automation.answer(prompt!.id, 'deny')
  await reading
})

test('turning it off for a connection ends its sessions and their takeovers', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  await f.take('build')
  f.setCli({ automation: false })
  assert.equal(f.store.automation.session(session), undefined)
  assert.equal(f.automation.locked(f.terminalId('build')), false, 'nothing stays locked')
})

test('a person taking the window back stops a send the runtime has not typed yet', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  await f.take('build')
  let resume!: () => void
  f.slow.send = new Promise((resolve) => (resume = resolve))
  const reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const sending = f.run(['terminals', 'send', f.terminalId('build'), 'rm -rf build'])
  // Its request reached the runtime, which has not typed it.
  await reached
  f.automation.setExclusive(target(f, 'build'), true)
  resume()
  const sent = await sending
  assert.equal(sent.code, 1)
  assert.match(sent.stderr, /took this terminal back in Canvas; nothing was typed/u)
  assert.deepEqual(
    f.calls.filter((call) => call.op === 'send'),
    [],
    'nothing was typed after 收回',
  )
  // Its window closing says that, not that a person took it.
  await f.take('docs')
  f.slow.send = new Promise((resolve) => (resume = resolve))
  const closedReached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const closing = f.run(['terminals', 'send', f.terminalId('docs'), 'make'])
  await closedReached
  f.store.directory.remove(f.terminalId('docs'))
  resume()
  assert.match((await closing).stderr, /terminal closed; nothing was typed/u)
})

test('waiting requests never take the slots of the connection’s other commands', async (t) => {
  const f = await automationFixture(t)
  const panes = ['origin-pane', 'build-pane', 'docs-pane']
  await Promise.all(panes.map((pane) => f.start({ pane })))
  const waiting = [...panes, ...panes].map((pane) => f.read('docs', pane))
  await prompted(f, 3)
  const listed = await f.canvas(['assets', 'ls'])
  assert.equal(listed.code, 0, listed.stderr)
  for (const prompt of f.store.snapshot().automation.prompts) f.automation.answer(prompt.id, 'deny')
  await Promise.all(waiting)
})

test('a request in flight stops when its session ends, and says why', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'view' })
  f.slow.read = new Promise(() => {})
  const reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const reading = f.read('build')
  // A person ends it while the read waits on the runtime.
  await reached
  f.automation.revoke(session)
  const read = await reading
  assert.equal(read.code, 1)
  assert.match(read.stderr, /a person ended it/u)
})

test('sessions in one pane or outside any run side by side, each named by its id', async (t) => {
  const f = await automationFixture(t)
  const one = await f.start({ pane: null })
  const two = await f.start({ pane: null })
  const pane = await f.start()
  const again = await f.start()
  assert.equal(new Set([one, two, pane, again]).size, 4)
  for (const id of [one, two, pane, again]) {
    assert.ok(f.store.automation.session(id), 'starting ends no other session')
    const status = await f.run(['status', '--session', id.toUpperCase()])
    assert.equal(status.code, 0, 'an id is read in any case')
    assert.equal(JSON.parse(status.stdout).session.id, id)
  }
})

test('a connection runs a few sessions at once; one more is refused and told which', async (t) => {
  const f = await automationFixture(t)
  f.store.updateSettings({ automation: { sessionLimit: 2 } })
  const one = await f.start({ name: 'one' })
  const two = await f.start({ name: 'two', pane: null })
  // Its pane learns the ids it started alone: another terminal's are that terminal's to use.
  const refused = await f.run(['start', '--name', 'three'])
  assert.equal(refused.code, 1)
  assert.equal(
    refused.stderr,
    [
      'canvas: this connection already runs 2 automation sessions, its limit in Canvas; end one first, with canvas automation end --session ID for those started here, or in Canvas:',
      `  ${one} "one" started in "Alpha/herdr/agent" ${f.terminalId('origin')}`,
      '  (another terminal’s) "two"',
      '',
    ].join('\n'),
  )
  assert.doesNotMatch((await f.run(['start'], 'docs-pane')).stderr, new RegExp(`${one}|${two}`))
  assert.deepEqual(
    f.store.automation.sessionsOf(f.connection.id).map((item) => item.id),
    [one, two],
    'nothing ends to make room',
  )
  assert.equal((await f.run(['end', '--session', one])).code, 0)
  assert.equal((await f.run(['start'], 'docs-pane')).code, 0)
})

test('every way a takeover ends tells the browsers, an ended session’s included', async (t) => {
  const f = await automationFixture(t)
  await f.start({ name: 'agent', preset: 'unsafe' })
  await f.take('build')
  const before = f.published.length
  assert.equal((await f.run(['end'])).code, 0)
  const next = await f.start({ name: 'agent' })
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.deepEqual(
    f.published.slice(before).filter((item) => item.terminalId === f.terminalId('build')),
    [
      {
        terminalId: f.terminalId('build'),
        message: { type: 'automation', takeover: null, exclusive: false },
      },
    ],
    'the browsers on it may type again',
  )
  // A person taking it back is marked apart from a session letting it go.
  f.automation.setPreset(next, 'unsafe')
  await f.take('build')
  f.automation.setExclusive(target(f, 'build'), true)
  assert.deepEqual(f.published.at(-1), {
    terminalId: f.terminalId('build'),
    message: { type: 'automation', takeover: null, exclusive: true },
  })
  assert.deepEqual(
    f.marks.map((mark) => mark.label),
    [
      'taken over by agent',
      'released as agent ended',
      'taken over by agent',
      'taken back from agent',
    ],
    'the window’s recording marks each',
  )
})

test('losing a herdr connection ends live control but keeps configured grants', async (t) => {
  const f = await automationFixture(t)
  const { connection, there } = elsewhere(f)
  const session = await f.start()
  f.store.automation.grant(session, there, 'read')
  f.store.automation.take(f.store.automation.session(session)!, there)
  const followed = f.follows.find((item) => item.connectionId === connection.id)
  assert.ok(followed, 'a connection any right points at is followed')
  followed.listener.failed(new Error('herdr went away'))
  assert.equal(f.store.automation.granted(session, there, 'read'), true)
  assert.equal(f.automation.locked(there.terminalId), false)
  assert.ok(f.store.automation.session(session), 'its session runs elsewhere and goes on')
  // A watch already broken when it is joined says nothing of what came after the break.
  f.watch.broken = true
  f.store.automation.grant(session, there, 'read')
  assert.equal(f.store.automation.granted(session, there, 'read'), true)
})

test('a herdr watch closed for good, for any reason, is lost as a broken one is', async (t) => {
  const f = await automationFixture(t)
  const { connection, there } = elsewhere(f)
  const session = await f.start()
  const watching = () =>
    f.follows.filter((item) => item.connectionId === connection.id && !item.disposed)
  // Its connections are released, as an edit that then fails releases them: nothing more is
  // watched there, and the connection is otherwise as it was.
  f.store.automation.grant(session, there, 'read')
  const first = watching()[0]!
  first.close()
  assert.equal(f.store.automation.granted(session, there, 'read'), true)
  assert.ok(f.store.automation.session(session), 'its session runs elsewhere and goes on')
  // A right there again is followed again, by a new watch.
  f.store.automation.grant(session, there, 'read')
  const [again] = watching().filter((item) => item !== first)
  assert.ok(again, 'followed anew')
  again.close()
  assert.equal(f.store.automation.granted(session, there, 'read'), true)
})

test('a broken watch on herdr ends its sessions with their rights; a person’s mark stays', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  await f.take('build')
  f.store.automation.grant(session, target(f, 'docs'), 'read')
  f.automation.setExclusive(target(f, 'origin'), true)
  assert.equal(f.follows.length, 1, 'a herdr connection is followed while sessions run on it')
  f.follows[0]!.listener.failed(new Error('herdr went away'))
  await tick()
  assert.equal(f.store.automation.session(session), undefined)
  assert.equal(f.store.automation.endedBecause(session), 'lost')
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.deepEqual(f.store.automation.grants(session), [])
  assert.equal(f.store.automation.exclusive(target(f, 'origin')), true)
  assert.equal(f.follows[0]!.disposed, true, 'with no session left, nothing is followed')
  assert.match((await f.run(['status', '--session', session])).stderr, /lost its connection/u)
  // Nothing follows herdr while Canvas is stopped: a restart ends its sessions too.
  const again = await f.start()
  const restarted = f.restart()
  t.after(() => restarted[Symbol.dispose]())
  assert.equal(f.store.automation.endedBecause(again), 'lost')
  assert.equal(f.store.automation.exclusive(target(f, 'origin')), true)
})

test('a session ends when its pane closes, and a pane nobody lists is outside any', async (t) => {
  const f = await automationFixture(t)
  const second = await f.start({ name: 'two', pane: 'origin-second' })
  assert.equal(f.store.automation.session(second)?.terminalId, f.terminalId('origin'))
  // The pane closes; its window stays.
  const origin = f.windows[0]!
  origin.panes = origin.panes.filter((pane) => pane.id !== 'origin-second')
  const old = await f.run(['status', '--session', second])
  assert.match(old.stderr, /its terminal closed/u)
  // A pane the connection does not list says nothing of where a session starts.
  const ghosts = await Promise.all(
    ['one', 'two'].map((name) => f.start({ name, pane: 'ghost-pane' })),
  )
  assert.deepEqual(
    ghosts.map((id) => {
      const session = f.store.automation.session(id)!
      return [session.pane, session.terminalId]
    }),
    [
      ['', undefined],
      ['', undefined],
    ],
    'both start outside any pane, neither replacing the other',
  )
})

test('a takeover idles from its last input; a send waiting on its outcome reads on', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  await f.take('build')
  f.store.updateSettings({ automation: { takeoverIdleMinutes: 1, sessionIdleHours: 1 } })
  const longAgo = () => {
    f.store.db.prepare('UPDATE automation_takeovers SET active_at=?').run(Date.now() - 7_200_000)
    f.store.db.prepare('UPDATE automation_sessions SET active_at=?').run(Date.now() - 7_200_000)
  }
  // Input on its way keeps the takeover, however long the runtime takes to type it.
  let typed!: () => void
  f.slow.send = new Promise((resolve) => (typed = resolve))
  const reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  let finish!: () => void
  f.slow.wait = new Promise((resolve) => (finish = resolve))
  const sending = f.run(['terminals', 'send', '--wait', f.terminalId('build'), 'make'])
  await reached
  longAgo()
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), true)
  // Typed, what remains is a wait, which holds nothing: idle, the takeover goes.
  typed()
  for (let i = 0; i < 100 && !f.calls.some((call) => call.op === 'send'); i++) await sleep(10)
  longAgo()
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.ok(f.store.automation.session(session), 'a session at work is not idle')
  // Its preset lets it read, so its wait goes on.
  finish()
  const sent = await sending
  assert.equal(sent.code, 0, sent.stderr)
  assert.equal(f.calls.filter((call) => call.op === 'send').length, 1)
})

test('input is counted where it happens, and whatever stops it after says it went', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  await f.take('build')
  // The runtime breaks once it has typed: the CLI must not think nothing went, and the log knows.
  f.slow.fails = true
  const broke = await f.run(['terminals', 'send', f.terminalId('build'), 'make'])
  assert.equal(broke.code, 1)
  assert.match(broke.stderr, /sent, then interrupted/u)
  const writes = () =>
    f.store.automation.log
      .timeline(session)
      .flatMap((row) => (row.kind === 'activity' ? row.terminals : []))
      .reduce((sum, item) => sum + item.writes, 0)
  assert.equal(writes(), 1)
  f.slow.fails = false
  // A take whose CLI went away while its target was looked up takes nothing. A take lists the
  // connection three times: the CLI finds the pane, the session its terminal, and the target.
  await f.start({ preset: 'unsafe', pane: 'docs-pane' })
  let lists = 0
  const { promise: looking, resolve: listed } = Promise.withResolvers<void>()
  const { promise: atTarget, resolve: reached } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists !== 3) return
    reached()
    return looking
  }
  const stop = new AbortController()
  const taking = f.run(['terminals', 'take', f.terminalId('origin')], 'docs-pane', {}, stop.signal)
  await atTarget
  stop.abort()
  await taking
  await sleep(50)
  listed()
  await sleep(50)
  assert.equal(f.automation.locked(f.terminalId('origin')), false)
})

test('a wait holds no takeover, and stops when the session may no longer read', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start({ preset: 'unsafe' })
  await f.take('build')
  f.store.updateSettings({ automation: { takeoverIdleMinutes: 1 } })
  let finish!: () => void
  f.slow.wait = new Promise((resolve) => (finish = resolve))
  let reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const waiting = f.run(['terminals', 'wait', f.terminalId('build'), '--timeout', '86400'])
  await reached
  f.store.db.prepare('UPDATE automation_takeovers SET active_at=?').run(Date.now() - 7_200_000)
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), false, 'waiting is not input')
  // The session's preset goes down while it waits: it may no longer read, and the wait ends.
  f.automation.setPreset(session, 'assist')
  const stopped = await waiting
  assert.equal(stopped.code, 1)
  assert.match(stopped.stderr, /may no longer read this terminal/u)
  // A read a person allowed once stays allowed, whatever its session's rights do meanwhile.
  f.store.updateSettings({ automation: { promptSeconds: 30 } })
  reached = new Promise<void>((resolve) => (f.slow.reached = resolve))
  const once = f.run(['terminals', 'wait', f.terminalId('docs')])
  for (let i = 0; i < 100 && !f.store.snapshot().automation.prompts.length; i++) await sleep(10)
  f.automation.answer(f.store.snapshot().automation.prompts[0]!.id, 'once')
  await reached
  f.automation.setPreset(session, 'view')
  f.automation.setPreset(session, 'assist')
  finish()
  assert.equal((await once).code, 0)
})

test('an aborted end request does not end the session', async (t) => {
  const f = await automationFixture(t)
  const session = await f.start()
  // `end` lists the connection twice: CLI finds its pane, then session() rechecks its origin.
  let lists = 0
  const { promise: hold, resolve: release } = Promise.withResolvers<void>()
  const { promise: atSession, resolve: reached } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists !== 2) return
    reached()
    return hold
  }
  const stop = new AbortController()
  const ending = f.run(['end'], 'origin-pane', {}, stop.signal)
  await atSession
  stop.abort()
  await ending
  await sleep(50)
  release()
  await sleep(50)
  assert.ok(f.store.automation.session(session), 'aborted end leaves the session running')
})

test('sweep releases multiple idle takeovers in one batched publish', async (t) => {
  const f = await automationFixture(t)
  await f.start({ preset: 'unsafe' })
  await f.take('build')
  await f.take('docs')
  f.store.updateSettings({ automation: { takeoverIdleMinutes: 1 } })
  f.store.db.prepare('UPDATE automation_takeovers SET active_at=?').run(Date.now() - 120_000)
  let changes = 0
  f.store.on('change', () => void changes++)
  f.automation.sweep()
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.equal(f.automation.locked(f.terminalId('docs')), false)
  assert.equal(changes, 1, 'all idle takeovers released in one change event')
})
