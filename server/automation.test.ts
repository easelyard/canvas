import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AutomationPreset } from '../shared/automation.ts'
import { idPattern } from '../shared/ids.ts'
import { connectFixture } from './test-connect.ts'
import { createTestConnection, createTestRuntime } from './test-runtime.ts'
import { testApp } from './test-app.ts'

type RunOptions = [pane?: string | null, env?: NodeJS.ProcessEnv, stop?: AbortSignal]
interface StartOptions {
  name?: string
  preset?: AutomationPreset
  /** The pane it starts in; null for outside any. */
  pane?: string | null
}

/** A machine's `canvas automation`, with the commands most tests begin with. */
async function fixture(t: TestContext) {
  const f = await connectFixture(t)
  const run = (args: string[], ...rest: RunOptions) => f.canvas(['automation', ...args], ...rest)
  const succeed = async (args: string[], pane?: string | null) => {
    const { code, stdout, stderr } = await run(args, pane)
    assert.equal(code, 0, stderr)
    return stdout.trim()
  }
  return {
    ...f,
    run,
    /** Starts a session, from the origin's pane unless told, and gives it a preset. */
    async start({ name, preset, pane }: StartOptions = {}) {
      const id = await succeed(['start', ...(name ? ['--name', name] : [])], pane)
      if (preset) f.automation.setPreset(id, preset)
      return id
    },
    take: (windowId: string, pane?: string | null) =>
      succeed(['terminals', 'take', f.terminalId(windowId)], pane),
    read: (windowId: string, ...rest: RunOptions) =>
      run(['terminals', 'read', f.terminalId(windowId)], ...rest),
  }
}
type Fixture = Awaited<ReturnType<typeof fixture>>

/** Waits for a prompt to show in the shared state, as a browser would see it. */
async function prompted(f: Fixture, count = 1) {
  for (let i = 0; i < 400; i++) {
    const prompts = f.store.snapshot().automation.prompts
    if (prompts.length >= count) return prompts
    await sleep(10)
  }
  assert.fail('no prompt reached the browsers')
}
const target = (f: Fixture, windowId: string) => ({
  terminalId: f.terminalId(windowId),
  connection: f.connection.name,
  window: windowId,
})
/** A terminal of another connection, whose herdr runtime automation may follow. */
function elsewhere(f: Fixture) {
  const connection = createTestConnection(f.store, { name: 'Beta' })
  const runtime = createTestRuntime(f.store, connection)
  const terminalId = f.store.directory.register(runtime.id, 'space', 'w1:t1', 'one')
  return { connection, runtime, there: { terminalId, connection: 'Beta', window: 'one' } }
}

test('reads ask a person, each answer applies as named, and silence denies', async (t) => {
  const f = await fixture(t)
  f.store.updateSettings({ automation: { promptSeconds: 5 } })
  const started = await f.run(['start', '--name', 'builder'])
  assert.equal(started.code, 0, started.stderr)
  const session = started.stdout.trim()
  assert.match(session, idPattern('session'))
  assert.match(started.stderr, new RegExp(`CANVAS_AUTOMATION_SESSION=${session} `))
  // Every browser knows the sessions that run, and whether each is at work; its terminal does not
  // show it.
  assert.deepEqual(f.store.snapshot().automation.sessions, [
    { id: session, name: 'builder', state: 'active' },
  ])
  assert.deepEqual(f.automation.windowState(f.terminalId('origin')), {
    type: 'automation',
    takeover: null,
    exclusive: false,
  })
  const ls = await f.run(['terminals', 'ls'])
  assert.deepEqual(
    JSON.parse(ls.stdout).terminals.map((item: { path: string; access: string }) => [
      item.path,
      item.access,
    ]),
    [
      ['Alpha/herdr/agent', 'none'],
      ['Alpha/herdr/build', 'none'],
      ['Alpha/herdr/docs', 'none'],
    ],
    'with no preset, ls names every terminal and the access it lacks',
  )

  // Denied.
  let reading = f.read('build')
  let [prompt] = await prompted(f)
  assert.deepEqual(
    [prompt!.name, prompt!.terminalId, prompt!.access],
    ['builder', f.terminalId('build'), 'read'],
  )
  assert.ok(f.automation.answer(prompt!.id, 'deny'))
  let read = await reading
  assert.equal(read.code, 1)
  assert.match(read.stderr, /a person denied/u)
  assert.deepEqual(f.calls, [], 'a denied read never reaches the terminal')

  // Once: this read only.
  reading = f.run(['terminals', 'read', f.terminalId('build'), '--lines', '5'])
  ;[prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'once')
  read = await reading
  assert.equal(read.code, 0, read.stderr)
  assert.equal(read.stdout, 'screen of build-pane\n')
  assert.deepEqual(f.calls.at(-1), { op: 'read', terminal: 'build-pane', lines: 5 })

  // This terminal for the session: asks no more for it, but still asks for another.
  reading = f.read('build')
  ;[prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'session')
  assert.equal((await reading).code, 0)
  assert.equal((await f.read('build')).code, 0)
  const listed = JSON.parse((await f.run(['terminals', 'ls'])).stdout)
  assert.deepEqual(
    listed.terminals.map((item: { path: string }) => item.path),
    ['Alpha/herdr/agent', 'Alpha/herdr/build', 'Alpha/herdr/docs'],
    'ls still names every terminal, whatever the session may read',
  )
  reading = f.read('docs')
  ;[prompt] = await prompted(f)
  assert.equal(prompt!.terminalId, f.terminalId('docs'))

  // No answer in time: denied, saying it was the deadline, not a person.
  read = await reading
  assert.equal(read.code, 1)
  assert.match(read.stderr, /nobody answered/u)
  assert.deepEqual(f.store.snapshot().automation.prompts, [])
  const expired = f.store.automation.log
    .timeline(session)
    .find((row) => row.kind === 'event' && row.event === 'answer' && row.answer === 'expired')
  assert.ok(expired, 'its timeline says it expired')
})

test('preset from a prompt covers every terminal; only a takeover lets a session type', async (t) => {
  const f = await fixture(t)
  const session = await f.start()
  const typed = await f.run(['terminals', 'send', f.terminalId('build'), 'make'])
  assert.equal(typed.code, 1)
  assert.match(typed.stderr, /take this terminal over first/u)

  const taking = f.run(['terminals', 'take', f.terminalId('build')])
  const [prompt] = await prompted(f)
  assert.equal(prompt!.access, 'take')
  assert.equal(
    f.automation.answer(prompt!.id, 'preset-view'),
    false,
    'read preset cannot answer a take',
  )
  f.automation.answer(prompt!.id, 'preset-unsafe')
  assert.equal((await taking).code, 0)
  assert.equal(f.store.automation.session(session)?.preset, 'unsafe')
  assert.ok(f.automation.locked(f.terminalId('build')), 'browsers may only read it now')
  assert.deepEqual(
    f.published.at(-1),
    {
      terminalId: f.terminalId('build'),
      message: {
        type: 'automation',
        takeover: { sessionId: session, name: f.store.automation.session(session)!.name },
        exclusive: false,
      },
    },
    'every viewer of the window is told who holds it',
  )
  assert.deepEqual(
    f.automation
      .sessions({ size: 15 })
      .items.find((item) => item.id === session)
      ?.takeovers.map((item) => item.terminalId),
    [f.terminalId('build')],
  )

  const sent = await f.run(['terminals', 'send', f.terminalId('build'), 'make test', '--json'])
  assert.equal(sent.code, 0, sent.stderr)
  assert.deepEqual(JSON.parse(sent.stdout), { sent: true }, 'the answer is the input, not a status')
  assert.deepEqual(f.calls.at(-1), {
    op: 'send',
    terminal: 'build-pane',
    text: 'make test',
    caller: `canvas:${session}`,
  })
  assert.equal((await f.run(['terminals', 'keys', f.terminalId('build'), 'ctrl+c'])).code, 0)
  assert.equal(
    (await f.run(['terminals', 'interrupt', f.terminalId('build')])).stdout,
    '{"key":"ctrl+c","outcome":"stopped"}\n',
  )
  // Preset read-write reads anything without asking.
  assert.equal((await f.read('docs')).code, 0)
  const waited = await f.run(['terminals', 'wait', f.terminalId('build')])
  assert.deepEqual(JSON.parse(waited.stdout), { ended: true, reason: 'status', status: 'idle' })

  const activity = f.store.automation.log.timeline(session).find((row) => row.kind === 'activity')
  assert.deepEqual(
    activity?.kind === 'activity' &&
      activity.terminals.map(({ window, reads, writes }) => [window, reads, writes]),
    [
      ['build', 1, 3],
      ['docs', 1, 0],
    ],
  )

  const { session: state } = JSON.parse((await f.run(['status'])).stdout)
  const [held] = state.takeovers
  assert.equal(held.id, f.terminalId('build'))
  assert.equal((await f.run(['terminals', 'release', held.id])).code, 0)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
})

test('a temporarily unavailable terminal can still be identified and released', async (t) => {
  const f = await fixture(t)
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
  const f = await fixture(t)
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

test('a takeover is exclusive across sessions, and a kept window refuses it outright', async (t) => {
  const f = await fixture(t)
  const first = await f.start({ name: 'first' })
  // Another terminal of the connection starts its own session.
  const second = await f.start({ name: 'second', pane: 'docs-pane' })
  for (const id of [first, second]) f.automation.setPreset(id, 'unsafe')
  await f.take('build')
  const refused = await f.run(['terminals', 'take', f.terminalId('build')], 'docs-pane')
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /taken over by "first"/u)
  const typed = await f.run(
    ['terminals', 'send', '--session', second, f.terminalId('build'), 'x'],
    null,
  )
  assert.match(typed.stderr, /taken over by "first"/u)
  // Reading is unaffected.
  assert.equal((await f.read('build', 'docs-pane')).code, 0)

  // 收回: a person keeps it. The takeover ends; nobody may take it again until they stop.
  f.automation.setExclusive(target(f, 'build'), true)
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.deepEqual(f.automation.windowState(f.terminalId('build')), {
    type: 'automation',
    takeover: null,
    exclusive: true,
  })
  for (const pane of ['origin-pane', 'docs-pane']) {
    const again = await f.run(['terminals', 'take', f.terminalId('build')], pane)
    assert.equal(again.code, 1)
    assert.match(
      again.stderr,
      /end Human only or restore the maximized or picture-in-picture card/u,
    )
  }
  assert.deepEqual(f.store.snapshot().automation.prompts, [], 'a kept window is never asked about')
  f.automation.setExclusive(target(f, 'build'), false)
  await f.take('build', 'docs-pane')
})

test('a session ends with end, revoke, or its terminal; idle takeovers are released', async (t) => {
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
  const session = await f.start({ preset: 'unsafe' })
  await f.take('build')
  f.setCli({ automation: false })
  assert.equal(f.store.automation.session(session), undefined)
  assert.equal(f.automation.locked(f.terminalId('build')), false, 'nothing stays locked')
})

test('a person taking the window back stops a send the runtime has not typed yet', async (t) => {
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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

test('losing a herdr connection takes every right on its terminals, whoever held it', async (t) => {
  const f = await fixture(t)
  const { connection, there } = elsewhere(f)
  const session = await f.start()
  f.store.automation.grant(session, there, 'read')
  f.store.automation.take(f.store.automation.session(session)!, there)
  const followed = f.follows.find((item) => item.connectionId === connection.id)
  assert.ok(followed, 'a connection any right points at is followed')
  followed.listener.failed(new Error('herdr went away'))
  assert.deepEqual(f.store.automation.grants(session), [])
  assert.equal(f.automation.locked(there.terminalId), false)
  assert.ok(f.store.automation.session(session), 'its session runs elsewhere and goes on')
  // A watch already broken when it is joined says nothing of what came after the break.
  f.watch.broken = true
  f.store.automation.grant(session, there, 'read')
  assert.equal(f.store.automation.granted(session, there, 'read'), true)
})

test('a herdr watch closed for good, for any reason, is lost as a broken one is', async (t) => {
  const f = await fixture(t)
  const { connection, there } = elsewhere(f)
  const session = await f.start()
  const watching = () =>
    f.follows.filter((item) => item.connectionId === connection.id && !item.disposed)
  // Its connections are released, as an edit that then fails releases them: nothing more is
  // watched there, and the connection is otherwise as it was.
  f.store.automation.grant(session, there, 'read')
  const first = watching()[0]!
  first.close()
  assert.deepEqual(f.store.automation.grants(session), [], 'nothing watched it meanwhile')
  assert.ok(f.store.automation.session(session), 'its session runs elsewhere and goes on')
  // A right there again is followed again, by a new watch.
  f.store.automation.grant(session, there, 'read')
  const [again] = watching().filter((item) => item !== first)
  assert.ok(again, 'followed anew')
  again.close()
  assert.deepEqual(f.store.automation.grants(session), [])
})

test('“only this time” allows one of the requests waiting on it; the rest ask again', async (t) => {
  const f = await fixture(t)
  const session = await f.start()
  const reads = [f.read('docs'), f.read('docs')]
  const [first] = await prompted(f)
  f.automation.answer(first!.id, 'once')
  const [again] = await prompted(f)
  assert.notEqual(again!.id, first!.id, 'the other request is asked about anew')
  f.automation.answer(again!.id, 'deny')
  const codes = (await Promise.all(reads)).map((result) => result.code).sort()
  assert.deepEqual(codes, [0, 1])
  assert.ok(f.store.automation.session(session))
})

test('a request whose CLI has gone takes no “only this time” from one still waiting', async (t) => {
  const f = await fixture(t)
  f.store.updateSettings({ automation: { promptSeconds: 5 } })
  await f.run(['start'])
  const stop = new AbortController()
  const gone = f.read('docs', 'origin-pane', {}, stop.signal)
  const [prompt] = await prompted(f)
  // A read lists the connection three times (its pane, its session's terminal, its target), then
  // joins the question at once.
  let lists = 0
  const { promise: joined, resolve: listed } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists === 3) listed()
  }
  const live = f.read('docs')
  await joined
  await sleep(50)
  f.slow.listing = undefined
  stop.abort()
  await gone
  await sleep(50)
  f.automation.answer(prompt!.id, 'once')
  assert.equal((await live).code, 0, 'the one still waiting is the one allowed')
  assert.deepEqual(f.store.snapshot().automation.prompts, [], 'and nobody is asked again')
})

test('an interrupted start replaces nothing', async (t) => {
  const f = await fixture(t)
  const kept = await f.start()
  // A start lists the connection twice: the CLI finds its pane, then the start reads it.
  let lists = 0
  const { promise: looking, resolve: listed } = Promise.withResolvers<void>()
  const { promise: atStart, resolve: reached } = Promise.withResolvers<void>()
  f.slow.listing = () => {
    if (++lists !== 2) return
    reached()
    return looking
  }
  const stop = new AbortController()
  const starting = f.run(['start'], 'origin-pane', {}, stop.signal)
  await atStart
  stop.abort()
  await starting
  await sleep(50)
  listed()
  await sleep(50)
  assert.ok(f.store.automation.session(kept), 'the pane keeps its session')
  assert.deepEqual(
    f.store.automation.sessionsOf(f.connection.id).map((item) => item.id),
    [kept],
    'and no other starts',
  )
})

test('View suspends one-time and persistent takeovers, including explicit grants', async (t) => {
  const f = await fixture(t)
  const session = await f.start({ name: 'agent', preset: 'unsafe' })
  await f.take('build')
  f.automation.setPreset(session, 'view')
  assert.equal(f.automation.locked(f.terminalId('build')), false)
  assert.equal(f.marks.at(-1)?.label, 'released by agent, its rights changed')
  // View also ends a takeover a person allowed just once.
  f.automation.setPreset(session, 'assist')
  const taking = f.run(['terminals', 'take', f.terminalId('docs')])
  const [prompt] = await prompted(f)
  f.automation.answer(prompt!.id, 'once')
  assert.equal((await taking).code, 0)
  const temporary = f.automation
    .sessionView(session)!
    .terminals.find((t) => t.terminalId === f.terminalId('docs'))
  assert.ok(temporary?.taken && temporary.once)
  assert.equal(temporary.access, null)
  f.automation.setPreset(session, 'view')
  assert.equal(f.automation.locked(f.terminalId('docs')), false)
  f.store.automation.grant(session, target(f, 'docs'), 'take')
  f.store.automation.setRule(session, 'notes.create', '', 'allow')
  assert.equal((await f.run(['terminals', 'take', f.terminalId('docs')])).code, 1)
  assert.equal((await f.run(['notes', 'create'])).code, 1)
  f.automation.setPreset(session, 'assist')
  await f.take('docs')
  // Who holds a window is said only to a session that may read it.
  const other = await f.start({ pane: 'build-pane' })
  const blind = await f.run(['terminals', 'send', f.terminalId('docs'), 'x'], 'build-pane')
  assert.match(blind.stderr, /another automation session has taken/u)
  f.automation.setPreset(other, 'view')
  const seeing = await f.run(['terminals', 'send', f.terminalId('docs'), 'x'], 'build-pane')
  assert.match(seeing.stderr, /taken over by "agent"/u)
})

test('the page revokes a grant as the page lists it', async (t) => {
  const f = await fixture(t)
  const session = await f.start()
  f.store.automation.grant(session, target(f, 'docs'), 'read')
  f.store.access.addSession('fixture')
  const app = testApp(f.store, { automation: f.automation })
  const api = (path: string, body?: unknown) =>
    app.request(`http://localhost/api/automation${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Host: 'localhost',
        Origin: 'http://localhost',
        Authorization: 'Bearer fixture',
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  const page = (await (await api('/sessions?size=15')).json()) as {
    items: Array<{ id: string; grants: Array<Record<string, string>> }>
  }
  const [grant] = page.items.find((item) => item.id === session)!.grants
  // As the page sends it: the grant's identity, from the grant the page was given.
  const { terminalId, access } = grant!
  const revoked = await api(`/sessions/${session}/revoke-grant`, { terminalId, access })
  assert.equal(revoked.status, 200)
  assert.deepEqual(f.store.automation.grants(session), [])
})

test('a broken watch on herdr ends its sessions with their rights; a person’s mark stays', async (t) => {
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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
  const f = await fixture(t)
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

test('workspace: explicit management covers only the new canvas, and undo preserves later human moves', async (t) => {
  const f = await fixture(t)
  const start = await f.start()
  const invoke = async (...args: string[]) => {
    const result = await f.run(args)
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const creating = invoke('canvases', 'create', '--name', 'Review', '--manage')
  const [prompt] = await prompted(f)
  assert.equal(prompt!.operation, 'canvases.manage')
  f.automation.answer(prompt!.id, 'once')
  const { id } = await creating
  const refused = await f.run(['notes', 'create', '--canvas', id, '--manage'])
  assert.match(refused.stderr, /canvases take/)
  await invoke('canvases', 'take', id)
  const [a, b] = await Promise.all(
    ['build', 'docs'].map(
      async (name) => (await invoke('canvases', 'add', id, f.terminalId(name))).affected[0],
    ),
  )
  await invoke('canvases', 'release', id)
  await invoke('canvases', 'take', id)
  const nodes = JSON.stringify([
    { id: a, x: 120 },
    { id: b, x: 150 },
  ])
  await invoke('canvases', 'layout', id, '--cards', nodes)
  f.store.canvases.applyLayout(id, [{ id: b, x: 300 }])
  assert.equal((await f.run(['canvases', 'layout', id, '--cards', nodes])).code, 1)
  await invoke('canvases', 'release', id)
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId: start, undo: true }), {
    restored: 1,
    skipped: 1,
  })
  const { canvas } = await invoke('canvases', 'show', id)
  assert.deepEqual(
    Object.fromEntries(canvas.cards.map((n: { id: string; x: number }) => [n.id, n.x])),
    { [a]: 80, [b]: 300 },
  )
  await invoke('canvases', 'take', id)
  await invoke('canvases', 'layout', id, '--cards', JSON.stringify([{ id: a, x: 200 }]))
  f.store.access.addSession('browser')
  const removal = f.store.canvases.removeCard(id, a, 'browser')!
  f.store.canvases.restoreCard(id, removal.undo!.token, 'browser')
  const { canvas: restored } = await invoke('canvases', 'show', id)
  assert.equal(restored.cards.find((card: { id: string }) => card.id === a).changed, true)
  await invoke('canvases', 'release', id)
  await invoke('canvases', 'release', id)
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId: start, undo: true }), {
    restored: 0,
    skipped: 1,
  })
})

test('workspace: undoing an edit of a deleted canvas restores nothing and forgets the edit', async (t) => {
  const f = await fixture(t)
  const sessionId = await f.start({ preset: 'unsafe' })
  const { id } = f.store.canvases.save({ name: 'Review', nodes: [] })
  for (const args of [['take'], ['add', f.terminalId('docs')], ['rename', '--name', 'Renamed']])
    assert.equal((await f.run(['canvases', args[0]!, id, ...args.slice(1)])).code, 0)
  f.store.canvases.remove(id)
  assert.deepEqual(f.automation.stopEdit({ kind: 'canvas', id, sessionId, undo: true }), {
    restored: 0,
    skipped: 2,
  })
  assert.equal(f.store.automation.summary().edits, undefined)
})

test('workspace: managing a new note grants only that note and records its own name', async (t) => {
  const f = await fixture(t)
  const run = (...args: string[]) => f.run(args)
  const session = await f.start({ preset: 'auto' })
  const canvas = JSON.parse(
    (await run('canvases', 'create', '--name', 'Review', '--manage')).stdout,
  )
  assert.equal((await run('canvases', 'take', canvas.id)).code, 0)
  const created = await run(
    'notes',
    'create',
    '--canvas',
    canvas.id,
    '--name',
    'Tasks',
    '--text',
    '- [ ] Publish',
    '--manage',
  )
  assert.equal(created.code, 0, created.stderr)
  const { id, version } = JSON.parse(created.stdout)
  const audit = f.automation.sessionView(session)!.timeline.flatMap((dot) => dot.rows)
  assert.ok(
    audit.some(
      (row) =>
        row.kind === 'event' &&
        row.event === 'operation' &&
        row.objectId === id &&
        row.label === 'Tasks' &&
        row.result === 'ok',
    ),
  )
  assert.equal((await run('notes', 'append', id, '--text', 'Follow up')).code, 0)
  assert.equal(f.store.automation.rule(session, 'notes.append', canvas.id), undefined)
  f.store.automation.setRule(session, 'notes.undo', id, 'ask')
  const undo = run('notes', 'undo', id)
  const [prompt] = await prompted(f)
  assert.equal((await run('notes', 'append', id, '--text', 'Next')).code, 0)
  f.automation.answer(prompt!.id, 'once')
  assert.match((await undo).stderr, /no change is available/)
  assert.ok(f.store.canvases.note(id)?.content.endsWith('Next'))
  f.store.automation.setRule(session, 'notes.check', id, 'ask')
  const stale = await run(
    'notes',
    'check',
    id,
    '--version',
    version,
    '--line',
    '1',
    '--checked',
    'true',
  )
  assert.match(stale.stderr, /changed/)
  assert.equal(f.store.snapshot().automation.prompts.length, 0)
})

test('workspace: a note edit too long to save leaves the change before it to be undone', async (t) => {
  const f = await fixture(t)
  const note = f.store.canvases.saveNote({ title: 'Log', content: 'a'.repeat(199_990) })
  const session = await f.start({ name: 'first', preset: 'unsafe' })
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'one'])).code, 0)
  const later = await f.start({ name: 'second', preset: 'unsafe', pane: 'build-pane' })
  const refused = await f.run(['notes', 'append', note.id, '--text', 'far too much'], 'build-pane')
  assert.equal(refused.code, 1)
  assert.deepEqual(
    f.store.snapshot().automation.edits!.map(({ id, sessionId, undo }) => [id, sessionId, undo]),
    [[note.id, session, true]],
  )
  assert.equal((await f.run(['notes', 'undo', note.id])).code, 0)
  assert.equal(f.store.canvases.note(note.id)!.content, note.content)
  // Once saved, a later session's change is the one there is to undo.
  assert.equal((await f.run(['notes', 'append', note.id, '--text', 'two'], 'build-pane')).code, 0)
  assert.equal(f.store.snapshot().automation.edits![0]!.sessionId, later)
})

test('workspace: drafts append a private section and note rewrites need takeover even in Unsafe', async (t) => {
  const f = await fixture(t)
  const session = await f.start({ preset: 'unsafe' })
  const terminal = f.terminalId('build')
  f.store.contents.updateComposer(target(f, 'build'), 'private')
  const show = ['composer', 'show', terminal]
  const edit = ['composer', 'append', terminal, '--text', 'draft']
  assert.equal((await f.run(edit)).code, 1)
  f.automation.setPreset(session, 'view')
  assert.equal((await f.run(show)).code, 1)
  f.automation.setPreset(session, 'auto')
  assert.equal(JSON.parse((await f.run(show)).stdout).content, 'private')
  f.automation.setPreset(session, 'unsafe')
  assert.equal((await f.run(['terminals', 'take', terminal])).code, 0)
  f.store.automation.setRule(session, 'composer', terminal, 'deny')
  assert.equal((await f.run(show)).code, 1)
  assert.equal((await f.run(edit)).code, 1)
  f.store.automation.setRule(session, 'composer', terminal, null)
  const append = await f.run(edit)
  assert.equal(append.code, 0, append.stderr)
  assert.doesNotMatch(append.stdout, /private/u)
  assert.equal(
    f.store.contents.composer(target(f, 'build'))?.content,
    'private\n\uFFFC---\uFFFC\ndraft',
  )
  const seen = JSON.parse((await f.run(show)).stdout)
  assert.equal(seen.content, f.store.contents.composer(target(f, 'build'))?.content)
  f.store.contents.updateComposer(target(f, 'build'), '')
  f.store.contents.updateComposer(target(f, 'build'), 'new')
  const current = f.store.contents.updateComposer(target(f, 'build'), 'newer')
  assert.equal(seen.version, current.version)
  const stale = await f.run([
    'composer',
    'set',
    terminal,
    '--version',
    String(seen.version),
    '--draft',
    seen.draft,
    '--text',
    'old',
  ])
  assert.equal(stale.code, 1)
  assert.equal(f.store.contents.composer(target(f, 'build'))?.content, 'newer')
  assert.equal((await f.run(['terminals', 'take', f.terminalId('origin')])).code, 1)
  assert(await f.automation.setGrant(session, target(f, 'build'), 'deny'))
  assert.equal((await f.run(['recording', 'status', terminal])).code, 1)
  assert(await f.automation.setGrant(session, target(f, 'build'), null))
  assert.equal((await f.run(['recording', 'status', terminal])).code, 0)
  const creating = await f.run(['notes', 'create', '--text=- [ ] test'])
  assert.equal(creating.code, 0, creating.stderr)
  const { id, version } = JSON.parse(creating.stdout)
  const rewrite = ['notes', 'edit', id, '--text', 'done', '--version', version]
  assert.equal((await f.run(rewrite)).code, 1)
  const check = await f.run([
    'notes',
    'check',
    id,
    '--line',
    '1',
    '--checked',
    'true',
    '--version',
    version,
  ])
  assert.equal(check.code, 0, check.stderr)
  assert.equal((await f.run(['notes', 'take', id])).code, 0)
  assert.equal((await f.run(rewrite)).code, 1)
  rewrite[rewrite.length - 1] = JSON.parse(check.stdout).version
  assert.equal((await f.run(rewrite)).code, 0)
  assert.equal((await f.run(['notes', 'undo', id])).code, 0)
  assert.equal(JSON.parse((await f.run(['notes', 'read', id])).stdout).content, '- [x] test')
})

test('workspace: a device history approval does not grant live views or survive revocation', async (t) => {
  const f = await fixture(t)
  const run = (...args: string[]) => f.run(args)
  const session = await f.start()
  const id = f.store.access.addSession('browser')
  using page = f.store.presence.open('browser', () => {})
  const canvas = { id: 'overview', name: 'Overview' }
  const note = { kind: 'note', id: 'cvn_111111111111', name: 'Private' } as const
  const visit = (card?: typeof note) =>
    f.store.presence.update('browser', {
      pageKey: page.pageKey,
      profile: { name: 'Desk', color: '#111111', avatar: 'data:image/png;base64,AAAA' },
      view: { canvas, card, width: 600, height: 400 },
      interaction: true,
    })
  visit()
  visit(note)
  f.store.automation.setRule(session, 'presence', '', 'deny')
  const show = run('devices', 'show', id)
  const [prompt] = await prompted(f)
  assert.equal(prompt!.operation, 'devices.history')
  assert.equal(prompt!.scope, '')
  f.automation.answer(prompt!.id, 'session')
  const detail = JSON.parse((await show).stdout).device
  assert.deepEqual(detail.recent[0].card, note)
  assert.equal(detail.views, undefined)
  f.store.automation.setRule(session, 'notes.read', note.id, 'deny')
  const restricted = [{ restricted: true }]
  assert.deepEqual(JSON.parse((await run('devices', 'show', id)).stdout).device.recent, restricted)
  const history = async (...args: string[]) =>
    JSON.parse((await run('devices', 'history', id, ...args)).stdout)
  const first = await history('--limit', '1')
  assert.deepEqual(first.items, restricted)
  assert.deepEqual((await history('--before', String(first.next))).items[0].canvas, canvas)
  f.store.updateSettings({ devices: { historyHours: 0 } })
  assert.deepEqual(await history(), { historyEnabled: false, items: [] })
  f.store.automation.setRule(session, 'devices.history', '', 'deny')
  assert.equal((await run('devices', 'history', id)).code, 1)
  f.store.automation.setRule(session, 'presence', '', 'allow')
  const live = JSON.parse((await run('presence')).stdout).devices[0]
  assert.deepEqual(live.views, restricted)
  assert.equal(live.recent, undefined)
})
